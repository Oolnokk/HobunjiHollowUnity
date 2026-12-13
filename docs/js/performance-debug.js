// Optional FPS/performance diagnostics and tree-source comparison controls.
// Loaded by debug.js. Heavy profiling work is disabled by default.
(function (root) {
  'use strict';
  if (!root || root.PerfProfiler) return;

  const FPS_PREF_KEY = 'hobunji_fps_counter_v1';
  const PROFILER_PREF_KEY = 'hobunji_perf_profiler_v1';
  const TREE_MODE_KEY = 'hobunji_tree_asset_mode_v1';
  const BACKDROP_BLUR_DIAGNOSTIC_KEY = 'hobunji_disable_backdrop_blur_v1';
  const FORCE_HIDDEN_PANELS_KEY = 'hobunji_force_hidden_panels_v1';
  const GPU_SYNC_DIAGNOSTIC_KEY = 'hobunji_gpu_sync_diagnostic_v1';

  const readStorage = (key, fallback = null) => {
    try {
      const value = root.localStorage?.getItem(key);
      return value == null ? fallback : value;
    } catch (_) { return fallback; }
  };
  const writeStorage = (key, value) => {
    try { root.localStorage?.setItem(key, String(value)); } catch (_) {}
  };
  const log = (message, level = 'info', category = 'render') => {
    if (typeof root.__farmLog === 'function') root.__farmLog(message, level, category);
    else if (level === 'warn' || level === 'error') console.warn(message);
  };

  let fpsEnabled = readStorage(FPS_PREF_KEY, '0') === '1';
  let profilerEnabled = readStorage(PROFILER_PREF_KEY, '0') === '1';
  let traceLivestockCallers = false; // Session-only expensive stack tracing, controlled by the mobile diagnostics checkbox.
  let backdropBlurDisabled = readStorage(BACKDROP_BLUR_DIAGNOSTIC_KEY, '0') === '1';
  let forceHiddenPanelsEnabled = readStorage(FORCE_HIDDEN_PANELS_KEY, '0') === '1';
  let gpuSyncDiagnosticEnabled = readStorage(GPU_SYNC_DIAGNOSTIC_KEY, '0') === '1';
  const perfState = {
    raf: 0,
    lastFrameTs: 0,
    sampleStart: 0,
    sampleFrames: 0,
    fps: 0,
    frameMs: 0,
    renderCpuMs: 0,
    renderSamples: 0,
    calls: 0,
    triangles: 0,
    points: 0,
    lines: 0,
    geometries: 0,
    textures: 0,
    lastScanTs: 0,
    scanMs: 0,
    geometryCategories: {},
    subsystem: new Map(),
    longTasks: 0,
    longTaskMs: 0,
    longTaskMaxMs: 0,
    longTaskObserver: null,
    longFrameObserver: null, // Opt-in Long Animation Frames observer attributes forced style/layout cost to browser-reported scripts.
    lastHeapBytes: 0,
    heapDeltaMbPerSec: 0,
    domNodeCount: 0,
  };

  function formatCount(value) {
    const n = Number(value) || 0;
    if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 1 : 2)}k`;
    return String(Math.round(n));
  }

  let saveBlobLengthCache = { revision: null, length: 0 }; // Profiler overlay's save-size line, keyed by HobunjiStorageQuota's save revision.

  function ensureProfilerOverlay() {
    let el = document.getElementById('perfProfilerOverlay');
    if (el) return el;
    el = document.createElement('pre');
    el.id = 'perfProfilerOverlay';
    Object.assign(el.style, {
      position: 'fixed', right: '10px', top: '10px', zIndex: '1000000', margin: '0',
      padding: '8px 10px', borderRadius: '8px', pointerEvents: 'none',
      background: 'rgba(3,8,16,.82)', color: '#dbeafe', border: '1px solid rgba(125,211,252,.3)',
      font: '11px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
      whiteSpace: 'pre-wrap', textShadow: '0 1px 2px #000', minWidth: '230px',
      // Bounded so it never covers the game: lists are capped in the overlay
      // text (overlayList), long lines wrap, and anything past the box is clipped.
      // Copy current (HobunjiCacheAudit) still reports everything.
      maxWidth: 'min(560px, 48vw)', maxHeight: '58vh', overflow: 'hidden', fontSize: '10px'
    });
    document.body.appendChild(el);
    return el;
  }

  function objectPerfCategory(obj) {
    const u = obj?.userData || {};
    const text = [obj?.name, u.kind, u.type, u.category, u.furnitureKey, u.treeSpecies, u.sourceObjectType]
      .filter(Boolean).join(' ').toLowerCase();
    if (/tree|shadewood|crowned|foliage|grass|bush|plant|crop|forest/.test(text)) return 'foliage';
    if (/terrain|ground|plateau|cliff|hill|river|water/.test(text)) return 'terrain';
    if (/path|road|brick/.test(text)) return 'paths';
    if (/player|npc|animal|creature|bandit|enemy|avatar|mount|pet/.test(text)) return 'characters';
    if (/house|building|furniture|wall|door|roof|stump|log/.test(text)) return 'structures';
    if (/particle|effect|vfx|trail|rain|snow/.test(text)) return 'effects';
    return 'other';
  }

  function meshTriangleCount(obj) {
    if (!obj?.isMesh || !obj.geometry) return 0;
    const geometry = obj.geometry;
    const count = geometry.index?.count ?? geometry.attributes?.position?.count ?? 0;
    let tris = count / 3;
    if (obj.isInstancedMesh) tris *= Math.max(0, Number(obj.count) || 0);
    return Number.isFinite(tris) ? tris : 0;
  }

  function scanVisibleGeometry(scene) {
    if (!scene) return;
    const start = performance.now();
    const categories = Object.create(null);
    const visit = obj => {
      if (!obj?.isMesh || obj.visible === false) return;
      const tris = meshTriangleCount(obj);
      if (!tris) return;
      const category = objectPerfCategory(obj);
      categories[category] = (categories[category] || 0) + tris;
    };
    if (typeof scene.traverseVisible === 'function') scene.traverseVisible(visit);
    else scene.traverse?.(visit);
    perfState.geometryCategories = categories;
    perfState.scanMs = performance.now() - start;
  }

  // Register only while profiling: ordinary renders pay no extra callback or timer.
  let removeRendererProfiler = null; // Unregisters the diagnostic render hook on disable.
  function installRendererProfiler() {
    if (removeRendererProfiler) return true;
    if (!root.RenderHooks?.register) return false;
    removeRendererProfiler = root.RenderHooks.register({
      id: 'performance-debug-native-pass',
      owner: 'performance-debug.js',
      scope: 'render',
      order: 1e9,
      appliesTo: ctx => ctx.renderer === root.__hobunjiGameRenderer,
      before: () => performance.now(),
      afterRender(ctx, startedAt) {
        if (!Number.isFinite(startedAt)) return;
        perfState.renderCpuMs += performance.now() - startedAt;
        perfState.renderSamples += 1;
        const info = ctx.renderer.info; // Current native submission counters, not preview renderer counters.
        if (info) {
          perfState.calls = Number(info.render?.drawCalls ?? info.render?.calls) || 0; // Running total within the world frame (see world-render-pipeline.js renderFrame).
          perfState.triangles = Number(info.render?.triangles) || 0;
          perfState.points = Number(info.render?.points) || 0;
          perfState.lines = Number(info.render?.lines) || 0;
          perfState.geometries = Number(info.memory?.geometries) || 0;
          perfState.textures = Number(info.memory?.textures) || 0;
        }
      },
    });
    return true;
  }

  function uninstallRendererProfiler() {
    removeRendererProfiler?.();
    removeRendererProfiler = null;
  }

  function ensureLongTaskObserver() {
    if (!profilerEnabled || perfState.longTaskObserver || !root.PerformanceObserver) return;
    try {
      // entry.duration is the BROWSER's own measurement of how long this
      // whole macrotask blocked the main thread -- including anything it
      // bundled in that no performance.now() bracket in this codebase ever
      // wrapped (e.g. style/layout recalculation the browser runs as part
      // of the same task right before rendering). Every scheduled callback
      // mechanism (rAF across ~70 files, MutationObserver, setInterval,
      // this game's own mousemove handler) has now been individually timed
      // and ruled out as the "outside gameLoop" cost, so the next test is
      // to compare the SUM of those against the browser's own longtask
      // duration total for the same window: if the browser's number is
      // bigger, the gap is real browser-internal work no JS timer can see.
      const observer = new root.PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          perfState.longTasks += 1;
          perfState.longTaskMs += entry.duration;
          if (entry.duration > perfState.longTaskMaxMs) perfState.longTaskMaxMs = entry.duration;
        }
      });
      observer.observe({ entryTypes: ['longtask'] });
      perfState.longTaskObserver = observer;
    } catch (_) {}
  }

  function stopLongTaskObserver() {
    try { perfState.longTaskObserver?.disconnect?.(); } catch (_) {}
    perfState.longTaskObserver = null;
  }

  const LONG_FRAME_SOURCE_LIMIT = 24; // Bounds retained script attribution records during long performance sessions.
  let longFrameSupported = null; // Null until an opt-in observation attempt; false means unsupported by this browser.
  let longFrameStats = null; // Reset when profiling begins; read by the mobile overlay and copied performance snapshots.

  function makeLongFrameStats() {
    return {
      frames: 0, totalMs: 0, maxMs: 0, styleLayoutPhaseMs: 0, styleLayoutFrames: 0, forcedStyleMs: 0,
      menuOpen: { frames: 0, totalMs: 0, styleLayoutPhaseMs: 0, forcedStyleMs: 0 },
      menuClosed: { frames: 0, totalMs: 0, styleLayoutPhaseMs: 0, forcedStyleMs: 0 },
      sources: new Map(),
    };
  }

  function longFrameSnapshot() {
    const stats = longFrameStats;
    return {
      supported: longFrameSupported,
      recording: !!perfState.longFrameObserver && profilerEnabled,
      frames: stats?.frames || 0,
      totalMs: Number((stats?.totalMs || 0).toFixed(2)),
      maxMs: Number((stats?.maxMs || 0).toFixed(2)),
      // This interval also includes rendering after the layout phase begins,
      // so it is NOT the pure Recalculate Style time from DevTools.
      styleLayoutPhaseMs: Number((stats?.styleLayoutPhaseMs || 0).toFixed(2)),
      styleLayoutFrames: stats?.styleLayoutFrames || 0,
      // This only counts synchronous style/layout forced within attributed scripts,
      // NOT the browser's entire Recalculate Style time shown in DevTools.
      forcedStyleMs: Number((stats?.forcedStyleMs || 0).toFixed(2)),
      menuOpen: { ...(stats?.menuOpen || { frames: 0, totalMs: 0, styleLayoutPhaseMs: 0, forcedStyleMs: 0 }) },
      menuClosed: { ...(stats?.menuClosed || { frames: 0, totalMs: 0, styleLayoutPhaseMs: 0, forcedStyleMs: 0 }) },
      scripts: [...(stats?.sources || [])].sort((a, b) => b[1].forcedStyleMs - a[1].forcedStyleMs)
        .slice(0, 8).map(([source, value]) => ({ source, ...value })),
    };
  }

  function ensureLongFrameObserver() {
    if (!profilerEnabled || perfState.longFrameObserver || !root.PerformanceObserver) return;
    longFrameStats = makeLongFrameStats();
    try {
      const observer = new root.PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (!profilerEnabled || !Number.isFinite(entry.duration)) continue;
          const stats = longFrameStats;
          if (!stats) continue;
          const duration = Math.max(0, entry.duration);
          const open = document.getElementById('menuPanel')?.classList?.contains('open') === true;
          const bucket = open ? stats.menuOpen : stats.menuClosed;
          stats.frames++;
          stats.totalMs += duration;
          stats.maxMs = Math.max(stats.maxMs, duration);
          bucket.frames++;
          bucket.totalMs += duration;
          const styleStart = Number(entry.styleAndLayoutStart); // Browser phase boundary, not a JS execution timer.
          const frameEnd = Number(entry.startTime) + duration;
          if (Number.isFinite(styleStart) && styleStart > 0 && Number.isFinite(frameEnd) && frameEnd >= styleStart) {
            const phaseMs = frameEnd - styleStart; // Upper bound: style/layout plus later rendering/presentation.
            stats.styleLayoutPhaseMs += phaseMs;
            stats.styleLayoutFrames++;
            bucket.styleLayoutPhaseMs += phaseMs;
          }
          for (const script of entry.scripts || []) {
            const forced = Math.max(0, Number(script?.forcedStyleAndLayoutDuration) || 0);
            if (!forced) continue;
            stats.forcedStyleMs += forced;
            bucket.forcedStyleMs += forced;
            const sourceURL = String(script.sourceURL || 'unattributed').split('?')[0];
            let source = sourceURL.includes('/docs/') ? sourceURL.slice(sourceURL.lastIndexOf('/docs/') + 6) : sourceURL.split('/').pop();
            source = (source || 'unattributed').slice(0, 100);
            if (!stats.sources.has(source) && stats.sources.size >= LONG_FRAME_SOURCE_LIMIT) source = 'other sources';
            const value = stats.sources.get(source) || { forcedStyleMs: 0, calls: 0 };
            value.forcedStyleMs += forced;
            value.calls++;
            stats.sources.set(source, value);
          }
        }
      });
      observer.observe({ type: 'long-animation-frame', buffered: false });
      perfState.longFrameObserver = observer;
      longFrameSupported = true;
    } catch (_) {
      longFrameSupported = false; // Old/non-Chromium browser: profiling works without the optional Long Animation Frames API.
    }
  }

  function stopLongFrameObserver() {
    try { perfState.longFrameObserver?.disconnect?.(); } catch (_) {}
    perfState.longFrameObserver = null;
  }

  // The outline transaction sits inside the held-object transaction. Its
  // lifetime timing includes the native draw and registered presentation
  // hooks. The world pipeline separately times the complete render passes.
  function outlineRenderPerfLine() {
    const snap = root.OutlineRenderPerformance?.snapshot?.();
    const lifetime = snap?.lifetime;
    if (!lifetime) return null;
    const order = ['base', 'pngDepth', 'shell', 'target', 'materialId', 'postOrDirect'];
    const parts = order
      .map(name => {
        const b = lifetime[name];
        if (!b?.renders) return null;
        return `${name} ${(b.cpuMs / b.renders).toFixed(2)}ms`;
      })
      .filter(Boolean);
    return parts.length ? `Outline-perf layer (native-ward of held-overlay): ${parts.join('  ')}` : null;
  }

  // Below this, a bucket rarely if ever mattered across every real snapshot
  // taken while chasing the "severe framerate" investigation (all
  // consistently well under 1ms) -- hidden so the overlay's fixed height
  // keeps showing the buckets that actually move, instead of scrolling them
  // off past the visible screen area under a wall of confirmed-boring ones.
  // 'gameLoop total' and 'render passes' are always shown regardless (see
  // profilerText) since they're the two top-level bars everything else
  // should be read against.
  const SUBSYSTEM_DISPLAY_FLOOR_MS = 0.5;
  const SCHEDULER_SUBSCRIBER_DISPLAY_FLOOR_MS = 0.1; // Opt-in profiler floor for scheduler callbacks; lower than subsystem floor because several small per-frame subscribers can add up.
  const SCHEDULER_PHASES = ['input', 'pre-game', 'pre-render', 'post-game'];

  function schedulerProfileSnapshot() {
    const debug = root.RuntimeFrameScheduler?.getDebug?.();
    if (!debug) return null;
    const phases = Object.fromEntries(SCHEDULER_PHASES.map(phase => [phase, 0]));
    const subscribers = [];
    let measuredSubscribers = 0;
    for (const entry of debug.entries || []) {
      const avg = Number(entry.averageDurationMs);
      if (!entry.enabled || !Number.isFinite(avg)) continue;
      measuredSubscribers++;
      if (Object.prototype.hasOwnProperty.call(phases, entry.phase)) phases[entry.phase] += avg;
      subscribers.push({
        id: entry.id,
        owner: entry.owner,
        phase: entry.phase,
        averageDurationMs: avg,
        lastDurationMs: Number(entry.lastDurationMs) || 0,
        callCount: Number(entry.callCount) || 0,
      });
    }
    subscribers.sort((a, b) => b.averageDurationMs - a.averageDurationMs);
    return {
      profilingEnabled: !!debug.profilingEnabled,
      measuredSubscribers,
      phases,
      // pre-render dispatch happens synchronously inside gameLoop's checkpoint,
      // so subtracting it again from frameMs would double-count it.
      outsideGameLoopMs: phases.input + phases['pre-game'] + phases['post-game'],
      preRenderInsideGameLoopMs: phases['pre-render'],
      subscribers,
    };
  }

  const OVERLAY_TIMED_ROWS = 12; // On-screen rows per list; the lists accumulate every name ever seen.
  const OVERLAY_CALLER_ROWS = 4;
  function overlayList(rows, limit) {
    if (rows.length <= limit) return rows;
    return [...rows.slice(0, limit), `  … +${rows.length - limit} more (Copy current has all)`];
  }

  function profilerText() {
    const avgRender = perfState.renderSamples ? perfState.renderCpuMs / perfState.renderSamples : 0;
    const geom = Object.entries(perfState.geometryCategories).sort((a,b) => b[1] - a[1]);
    const totalGeom = geom.reduce((sum, pair) => sum + pair[1], 0);
    const topGeom = geom[0];
    const allSubsystems = [...perfState.subsystem.entries()].sort((a,b) => b[1].avg - a[1].avg);
    const gameLoopTotal = perfState.subsystem.get('gameLoop total');
    const subsystems = allSubsystems.filter(([name, value]) => name !== 'gameLoop total' && value.avg >= SUBSYSTEM_DISPLAY_FLOOR_MS);
    // _loadWorldLivestock's caller-tracking entries deliberately record 0ms
    // (they're pure call-site counters, not timings), so the floor filter
    // above would hide them forever regardless of how often they fire --
    // exactly the opposite of what a counter needs. Shown separately,
    // sorted by count, uncapped by SUBSYSTEM_DISPLAY_FLOOR_MS.
    const livestockCallers = allSubsystems
      .filter(([name]) => name.startsWith('_loadWorldLivestock miss caller: '))
      .sort((a, b) => b[1].samples - a[1].samples);
    // Same reasoning one level up: currentLivestock() in livestock-nursery.js
    // turned out to be _loadWorldLivestock's single biggest caller by far, but
    // it itself has ~20 call sites, so this tracks ITS real caller the same way.
    const currentLivestockCallers = allSubsystems
      .filter(([name]) => name.startsWith('currentLivestock miss caller: '))
      .sort((a, b) => b[1].samples - a[1].samples);
    const wildlifeLod = root.WildernessSimulationLOD?.snapshot?.(); // Adds active/sleeping creature counts to the same mobile-visible overlay.
    const groundDetour = perfState.subsystem.get('creature ground detour search'); // Peak search cost stays visible even if most attempts are cheap.
    const cliffDetour = perfState.subsystem.get('creature cliff entry search'); // Separates searches for a handhold from normal ground detours.
    const frozenPortraits = root.PNGPlaneAvatar?.meshBudget?.frozenSnapshot?.(); // Expose pose reuse in the mobile performance overlay.
    const outlinePerfLine = outlineRenderPerfLine();
    const npcVisual = root.NpcViewFrustumCull?.snapshot?.() || null; // Counters for the last world-render view, independent of NPC simulation.
    const actorOcclusion = root.ActorRenderOcclusion?.snapshot?.() || null; // Mobile-query culling counts without devtools.
    const schedulerProfile = schedulerProfileSnapshot();
    const schedulerOutsideMs = schedulerProfile?.outsideGameLoopMs || 0;
    const unattributedFrameMs = gameLoopTotal ? perfState.frameMs - gameLoopTotal.avg - schedulerOutsideMs : null;
    const schedulerTop = (schedulerProfile?.subscribers || [])
      .filter(entry => entry.averageDurationMs >= SCHEDULER_SUBSCRIBER_DISPLAY_FLOOR_MS)
      .slice(0, 8);
    const topLine = topGeom
      ? `${topGeom[0]} ${formatCount(topGeom[1])} tris (${totalGeom ? Math.round(topGeom[1] / totalGeom * 100) : 0}%)`
      : 'not scanned yet';
    return [
      `FPS ${perfState.fps.toFixed(1)}   frame ${perfState.frameMs.toFixed(2)} ms`,
      // RuntimeFrameScheduler now owns substantial work before/after gameLoop.
      // Only input/pre-game/post-game are truly outside gameLoop; pre-render
      // runs inside gameLoop's checkpoint and is already included in its total.
      gameLoopTotal
        ? `gameLoop total ${gameLoopTotal.avg.toFixed(2)} ms   scheduler-outside ${schedulerOutsideMs.toFixed(2)} ms   unattributed ${unattributedFrameMs.toFixed(2)} ms`
        : 'gameLoop total: not sampled yet',
      schedulerProfile
        ? `Scheduler phases avg: input ${schedulerProfile.phases.input.toFixed(2)}  pre-game ${schedulerProfile.phases['pre-game'].toFixed(2)}  pre-render* ${schedulerProfile.phases['pre-render'].toFixed(2)}  post-game ${schedulerProfile.phases['post-game'].toFixed(2)} ms\n  *pre-render is already inside gameLoop`
        : 'Scheduler profiling: unavailable',
      schedulerTop.length
        ? `Scheduler top (avg ≥${SCHEDULER_SUBSCRIBER_DISPLAY_FLOOR_MS}ms):\n${schedulerTop.map(entry => `  ${entry.id} [${entry.phase}] ${entry.averageDurationMs.toFixed(2)} ms  last ${entry.lastDurationMs.toFixed(2)} ms  ×${entry.callCount}`).join('\n')}`
        : (schedulerProfile?.profilingEnabled ? 'Scheduler top: none above display floor yet' : 'Scheduler timings: profiler disabled'),
      ...(outlinePerfLine ? [outlinePerfLine] : []),
      ...(frozenPortraits?.enabled ? [`Frozen portraits: ${frozenPortraits.flat} flat · ${frozenPortraits.posed} baked · ${frozenPortraits.trianglesSaved} fewer triangles per eligible draw`] : []),
      npcVisual ? `NPC view cull: ${npcVisual.hidden}/${npcVisual.eligible} camera-hidden · ${npcVisual.replayHidden}/${npcVisual.replayChecks} depth-replay skips · ${npcVisual.close} near · ${npcVisual.inside} onscreen${npcVisual.diagnostic ? ' · TEST: all NPC visuals hidden' : ''}` : 'NPC view culling: unavailable',
      actorOcclusion ? `Actor occlusion: ${actorOcclusion.frustumHidden} frustum · ${actorOcclusion.occludedHidden} covered · ${actorOcclusion.visible} drawn · ${actorOcclusion.corpseFrustumHidden + actorOcclusion.corpseOccludedHidden}/${actorOcclusion.corpseCandidates} corpse rigs culled · ${actorOcclusion.probes} GPU probes · ${actorOcclusion.queriesPending} pending · ${actorOcclusion.gpuAvailable ? 'WebGL2 active' : actorOcclusion.gpuError ? 'fail-open' : 'GPU unavailable'}` : 'Actor occlusion: unavailable',
      (() => { // AutoLOD effect on this frame's draws.
        const lod = root.GeometryAutoLOD?.snapshot?.();
        return `Render reuse: ${lod?.enabled ? `${lod.renderGeometryChecks} AutoLOD source checks · ${lod.renderSwaps} draw swaps` : 'AutoLOD off'}`;
      })(),
      `Native render CPU/pass ${avgRender.toFixed(2)} ms`,
      `Creature path searches: ground ${groundDetour?.samples || 0} (max ${(groundDetour?.max || 0).toFixed(2)} ms) · cliff ${cliffDetour?.samples || 0} (max ${(cliffDetour?.max || 0).toFixed(2)} ms)`,
      `Draw calls ${formatCount(perfState.calls)}   tris ${formatCount(perfState.triangles)}`,
      `GPU refs  geom ${formatCount(perfState.geometries)}   tex ${formatCount(perfState.textures)}`,
      `Top visible geometry: ${topLine}`,
      // ×N (samples) matters most for the rAF: call-site buckets: a call
      // site averaging 2ms that only ever fired once is a one-time cost, but
      // the same 2ms average firing hundreds of times is a real per-second
      // budget problem the plain average alone can't distinguish.
      subsystems.length
        ? `Timed (≥${SUBSYSTEM_DISPLAY_FLOOR_MS}ms):\n${overlayList(subsystems.map(([name, value]) => `  ${name} ${value.avg.toFixed(2)} ms  ×${value.samples}`), OVERLAY_TIMED_ROWS).join('\n')}`
        : 'Timed subsystems: none above the display floor',
      ...(livestockCallers.length
        ? [`_loadWorldLivestock cache-miss callers:\n${overlayList(livestockCallers.map(([name, value]) => `  ${name.slice('_loadWorldLivestock miss caller: '.length)}  ×${value.samples}`), OVERLAY_CALLER_ROWS).join('\n')}`]
        : []),
      ...(currentLivestockCallers.length
        ? [`currentLivestock() (livestock-nursery.js) callers:\n${overlayList(currentLivestockCallers.map(([name, value]) => `  ${name.slice('currentLivestock miss caller: '.length)}  ×${value.samples}`), OVERLAY_CALLER_ROWS).join('\n')}`]
        : []),
      wildlifeLod ? `LOD bandits ${wildlifeLod.activeBandits}/${wildlifeLod.totalBandits} active · wildlife ${wildlifeLod.visuallyActiveWildlife}/${wildlifeLod.totalWildlife} visible` : 'LOD counts unavailable',
      // longTaskMs is the browser's OWN measured total main-thread-blocking
      // time for these tasks, independent of every performance.now()
      // bracket in this file -- compare it against gameLoop total (and the
      // Timed list above) above: if it's meaningfully bigger, some of what
      // the browser bundles into these tasks (e.g. style/layout work done
      // just before a rAF callback runs) isn't captured by any JS timer.
      `Long tasks: ${perfState.longTasks}  Σ${perfState.longTaskMs.toFixed(1)}ms  max ${perfState.longTaskMaxMs.toFixed(1)}ms   profiler scan ${perfState.scanMs.toFixed(2)} ms`,
      (() => {
        const sample = longFrameSnapshot(); // LoAF measures long frames and attributed forced layouts, not the total browser style recalculation.
        if (!sample.supported) return 'Long frames / forced layout: browser API unavailable';
        const forcedTop = sample.scripts.slice(0, 3).map(script => `${script.source} ${script.forcedStyleMs.toFixed(1)}ms ×${script.calls}`).join('; ');
        return `Long frames (≥50ms): ${sample.frames}, total ${sample.totalMs.toFixed(0)}ms, max ${sample.maxMs.toFixed(0)}ms; browser style/layout-to-end ${sample.styleLayoutPhaseMs.toFixed(1)}ms (${sample.styleLayoutFrames} frames); forced style/layout ${sample.forcedStyleMs.toFixed(1)}ms (open ${sample.menuOpen.frames} frames / closed ${sample.menuClosed.frames})${forcedTop ? ' | Forced layout sources: ' + forcedTop : ''}`;
      })(),
      // Chrome-only. A large sustained value here (tens of MB/sec) points at
      // GC pauses as a real candidate for time that isn't inside gameLoop
      // and wasn't caught by the rAF/MutationObserver instrumentation --
      // neither of those can see GC time, since it doesn't belong to any
      // one JS callback's own measured duration.
      perfState.lastHeapBytes
        ? `JS heap: ${(perfState.lastHeapBytes / 1e6).toFixed(1)} MB   Δ ${perfState.heapDeltaMbPerSec >= 0 ? '+' : ''}${perfState.heapDeltaMbPerSec.toFixed(1)} MB/s`
        : 'JS heap: unavailable (non-Chromium browser)',
      // A large, growing count here (thousands+) is circumstantial evidence
      // for the "outside gameLoop" cost being browser-internal style/layout
      // recalculation of DOM subtrees that stay mounted (at opacity:0) while
      // "closed" -- see setForceHiddenPanelsEnabled below for the toggle
      // that tests this directly.
      `DOM nodes: ${formatCount(perfState.domNodeCount)}`,
      // DevTools' own Bottom-up profile named _loadWorldLivestock() (which
      // does JSON.parse(localStorage.getItem('hobunjiSaveMeta'))) as an 11%
      // self-time cost. An audit of every caller found no redundant
      // repeated-in-a-loop calls -- each already parses once and reuses the
      // result -- so the likely remaining explanation is simply that this
      // blob (every world's livestock/breeding/storage/calendar/farm layout
      // data, all in one JSON string) is large enough that even the existing
      // once-per-frame-batch cache is expensive purely from its size. This
      // reads its live size directly to confirm or rule that out.
      (() => {
        try {
          // Re-read only when the storage guard reports a new save revision: a
          // multi-MB getItem twice a second was itself a visible overlay cost.
          const revision = root.HobunjiStorageQuota?.getSaveMetaRevision?.();
          if (revision === undefined || revision !== saveBlobLengthCache.revision) {
            const raw = root.localStorage?.getItem('hobunjiSaveMeta');
            saveBlobLengthCache = { revision, length: raw ? raw.length : 0 };
          }
          const length = saveBlobLengthCache.length;
          return length ? `Save blob (hobunjiSaveMeta): ${(length / 1e6).toFixed(2)} MB (${formatCount(length)} chars)` : 'Save blob (hobunjiSaveMeta): not present';
        } catch (_) { return 'Save blob (hobunjiSaveMeta): unavailable'; }
      })(),
    ].join('\n');
  }

  // Periodic text updates change the existing text node in place. Replacing it
  // (textContent =) is a child-list change, which makes Chrome re-check :has()
  // rules on its ancestors; a character-data change does not.
  function setTextInPlace(element, text) {
    const node = element.firstChild;
    if (node && node.nodeType === 3 && !node.nextSibling) { if (node.data !== text) node.data = text; }
    else if (element.textContent !== text) element.textContent = text;
  }

  function updatePerformanceUI(now) {
    const fpsEl = document.getElementById('fpsCounter');
    if (fpsEl) {
      fpsEl.style.display = fpsEnabled ? 'block' : 'none';
      if (fpsEnabled) setTextInPlace(fpsEl, `FPS: ${perfState.fps ? perfState.fps.toFixed(0) : '--'}`);
    }
    const overlay = document.getElementById('perfProfilerOverlay');
    if (profilerEnabled) {
      if (now - perfState.lastScanTs >= 1000) {
        perfState.lastScanTs = now;
        scanVisibleGeometry(getDevActiveScene());
      }
      const target = overlay || ensureProfilerOverlay();
      target.style.display = 'block';
      setTextInPlace(target, profilerText());
      perfState.renderCpuMs = 0;
      perfState.renderSamples = 0;
      perfState.longTasks = 0;
      perfState.longTaskMs = 0;
      perfState.longTaskMaxMs = 0;
    } else if (overlay) overlay.style.display = 'none';
  }

  const FRAME_LOOP_SCHEDULER_ID = 'performance-debug-frame-loop';
  let frameLoopRegistered = false;
  let frameLoopActive = false;

  function frameLoop(frameContext) {
    const ts = Number(frameContext?.timestamp) || performance.now();
    if (!fpsEnabled && !profilerEnabled) return;
    if (!perfState.lastFrameTs) perfState.lastFrameTs = ts;
    const delta = Math.max(0, ts - perfState.lastFrameTs);
    perfState.lastFrameTs = ts;
    if (delta > 0 && delta < 1000) perfState.frameMs = perfState.frameMs ? perfState.frameMs * 0.9 + delta * 0.1 : delta;
    if (!perfState.sampleStart) perfState.sampleStart = ts;
    perfState.sampleFrames += 1;
    const elapsed = ts - perfState.sampleStart;
    if (elapsed >= 500) {
      perfState.fps = perfState.sampleFrames * 1000 / Math.max(1, elapsed);
      perfState.sampleFrames = 0;
      perfState.sampleStart = ts;
      // Chrome-only (root.performance.memory doesn't exist in Firefox/Safari).
      // A sustained high allocation rate here would point at GC pauses as the
      // 'outside gameLoop' cost -- several hot-path functions across this
      // codebase build a fresh array every single frame ([...pending],
      // [...managed], [...ground, ...held], etc.), and unlike the rAF/
      // MutationObserver work already ruled out, GC time doesn't belong to
      // any specific JS callback's own measured duration, so neither of
      // those wrappers could have shown it even in principle.
      const heapBytes = root.performance?.memory?.usedJSHeapSize;
      if (Number.isFinite(heapBytes)) {
        if (perfState.lastHeapBytes) {
          const deltaBytes = heapBytes - perfState.lastHeapBytes;
          perfState.heapDeltaMbPerSec = (deltaBytes / 1e6) / (elapsed / 1000);
        }
        perfState.lastHeapBytes = heapBytes;
      }
      // Cheap enough (a single querySelectorAll pass) only because it's
      // gated to this same 500ms tick rather than running every frame.
      if (profilerEnabled) perfState.domNodeCount = document.querySelectorAll('*').length;
      updatePerformanceUI(ts);
    }
  }

  function startFrameLoopIfNeeded() {
    const active = fpsEnabled || profilerEnabled;
    if (active && !frameLoopActive) {
      perfState.lastFrameTs = 0;
      perfState.sampleStart = 0;
      perfState.sampleFrames = 0;
    }
    frameLoopActive = active;
    if (!frameLoopRegistered) {
      if (!active) return;
      frameLoopRegistered = true;
      root.RuntimeFrameScheduler.register(FRAME_LOOP_SCHEDULER_ID, frameLoop, {
        owner: 'PerformanceDebug',
        description: 'Updates the opt-in FPS counter / profiler overlay.',
      });
      return;
    }
    root.RuntimeFrameScheduler.setEnabled(FRAME_LOOP_SCHEDULER_ID, active);
  }

  function setFpsEnabled(enabled) {
    fpsEnabled = !!enabled;
    writeStorage(FPS_PREF_KEY, fpsEnabled ? '1' : '0');
    const input = document.getElementById('settingFpsCounter');
    if (input) input.checked = fpsEnabled;
    const el = document.getElementById('fpsCounter');
    if (el) el.style.display = fpsEnabled ? 'block' : 'none';
    startFrameLoopIfNeeded();
  }

  function setProfilerEnabled(enabled) {
    profilerEnabled = !!enabled;
    writeStorage(PROFILER_PREF_KEY, profilerEnabled ? '1' : '0');
    const input = document.getElementById('settingPerfProfiler');
    if (input) input.checked = profilerEnabled;
    root.RuntimeFrameScheduler?.setProfilingEnabled?.(profilerEnabled); // Scheduler timings are opt-in with the existing profiler so ordinary gameplay keeps the zero-timer-overhead path.
    if (profilerEnabled) {
      installRendererProfiler();
      ensureLongTaskObserver();
      ensureLongFrameObserver(); // Browser-provided attribution for >50ms frames, opt-in alongside existing profiling.
      ensureProfilerOverlay();
    } else {
      uninstallRendererProfiler();
      stopLongTaskObserver();
      stopLongFrameObserver();
      const overlay = document.getElementById('perfProfilerOverlay');
      if (overlay) overlay.style.display = 'none';
    }
    startFrameLoopIfNeeded();
  }

  // Diagnostic toggle, not a real fix: this codebase uses backdrop-filter:
  // blur() in 30+ places (docs/style.css, docs/onboarding.css,
  // docs/cooking-ui.css), including #menuPanel at blur(24px) -- the single
  // largest radius in the file. #menuPanel and several other panels stay
  // mounted at opacity:0 rather than display:none while "closed" (so their
  // open/close CSS transition has something to animate), but opacity does
  // NOT let a browser skip the backdrop-filter compositing cost the way
  // display:none would -- the compositor still has to keep re-sampling and
  // blurring whatever's behind the panel (the animating 3D scene) every
  // single frame, for as long as the panel is mounted, whether or not it's
  // actually visible. That cost happens entirely in the browser's own
  // paint/composite pipeline, never inside any JS callback -- which is
  // exactly why it wouldn't show up in either the requestAnimationFrame or
  // MutationObserver auto-instrumentation above; JS-side timing has no way
  // to see it. This toggle removes every backdrop-filter on the page via one
  // !important override, so its FPS impact (if any) can be checked directly
  // instead of guessed at from the outside.
  function setBackdropBlurDisabled(disabled) {
    backdropBlurDisabled = !!disabled;
    writeStorage(BACKDROP_BLUR_DIAGNOSTIC_KEY, backdropBlurDisabled ? '1' : '0');
    const input = document.getElementById('settingDisableBackdropBlur');
    if (input) input.checked = backdropBlurDisabled;
    const STYLE_ID = 'hobunjiDisableBackdropBlurStyle';
    let styleEl = document.getElementById(STYLE_ID);
    if (backdropBlurDisabled) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
        styleEl.textContent = '*, *::before, *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }';
        document.head.appendChild(styleEl);
      }
    } else if (styleEl) {
      styleEl.remove();
    }
  }

  // Diagnostic toggle, not a real fix: even with backdrop-filter removed
  // (the toggle above), #menuPanel and #houseLayoutModal stay mounted in the
  // page at opacity:0 (not display:none) while "closed", specifically so
  // their open/close transition has something to animate. But opacity:0
  // does NOT let the browser skip recalculating style and layout for that
  // subtree the way display:none would -- #menuPanel in particular carries
  // the full inventory/farm/compendium/etc. content, a large and complex DOM
  // tree, and any mutation inside it (even one driven by gameplay code that
  // has no idea the panel is closed) can force the browser to redo
  // style/layout work for the whole thing. That recalculation happens in a
  // browser-internal phase between JS execution and paint -- structurally
  // invisible to both the requestAnimationFrame and MutationObserver
  // auto-instrumentation above, for the same underlying reason
  // backdrop-filter's composite cost was invisible to them: it isn't JS
  // execution time at all. This toggle forces a real display:none on these
  // two known opacity-based panels while they're closed, so their DOM
  // subtree drops out of layout entirely until reopened -- a harder, uglier
  // version of "closed" than the game normally uses (no fade transition
  // while this is on), but useful to isolate whether this is a real cost
  // before touching anything.
  function setForceHiddenPanelsEnabled(enabled) {
    forceHiddenPanelsEnabled = !!enabled;
    writeStorage(FORCE_HIDDEN_PANELS_KEY, forceHiddenPanelsEnabled ? '1' : '0');
    const input = document.getElementById('settingForceHiddenPanels');
    if (input) input.checked = forceHiddenPanelsEnabled;
    const STYLE_ID = 'hobunjiForceHiddenPanelsStyle';
    let styleEl = document.getElementById(STYLE_ID);
    if (forceHiddenPanelsEnabled) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
        styleEl.textContent = '#menuPanel:not(.open), #houseLayoutModal:not(.open) { display: none !important; }';
        document.head.appendChild(styleEl);
      }
    } else if (styleEl) {
      styleEl.remove();
    }
  }

  // Diagnostic toggle, not a real fix, and unlike the two above this one has
  // real overhead of its own while it's on: rAF, MutationObserver, and
  // setInterval have all now been ruled out as the dominant "outside
  // gameLoop" cost (none of them, even combined, come close to the gap seen
  // on real samples), which points at something none of those could ever
  // see in principle -- GPU-side backpressure. Every "render:"/"held-overlay:"
  // bucket already added to game.js only times how long the CPU took to
  // *issue* that pass's draw calls; WebGL is asynchronous, so none of that
  // says anything about how long the GPU actually took to execute them. If
  // the GPU falls behind (plausible here: the outline-render architecture
  // does up to ~9 full/partial scene passes per frame), the browser can't
  // call the next requestAnimationFrame until the previous frame's buffer
  // swap completes, and that wait happens entirely outside any JS callback
  // this file could time -- exactly the shape of the "outside gameLoop" gap.
  // gl.readPixels() on the default framebuffer forces a full pipeline flush,
  // so timing it right after this frame's last render call reveals real GPU
  // completion time instead of just CPU issue time. This is genuinely
  // expensive (it defeats the CPU/GPU pipelining that makes WebGL fast in
  // the first place), so it's off by default and meant to be flipped on just
  // long enough to get one clear reading, then off again.
  const gpuSyncPixelBuffer = new Uint8Array(4);
  function gpuSyncDiagnostic(renderer) {
    if (!gpuSyncDiagnosticEnabled || !profilerEnabled) return;
    if (renderer?.isWebGPURenderer) {
      // WebGPU cannot stall the CPU on the GPU: time how long the queue takes to
      // finish this frame's submitted work instead (resolves on a later task).
      const done = window.HobunjiRenderer?.gpuDone?.(renderer);
      if (!done) return;
      const start = performance.now();
      done.then(() => recordSubsystem('GPU sync (queue work done)', performance.now() - start), () => {});
      return;
    }
    const gl = renderer?.getContext?.();
    if (!gl) return;
    const start = performance.now();
    try {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, gpuSyncPixelBuffer);
    } catch (_) { return; }
    recordSubsystem('GPU sync (forced readPixels)', performance.now() - start);
  }
  root.__hobunjiGpuSyncDiagnostic = gpuSyncDiagnostic;

  function setGpuSyncDiagnosticEnabled(enabled) {
    gpuSyncDiagnosticEnabled = !!enabled;
    writeStorage(GPU_SYNC_DIAGNOSTIC_KEY, gpuSyncDiagnosticEnabled ? '1' : '0');
    const input = document.getElementById('settingGpuSyncDiagnostic');
    if (input) input.checked = gpuSyncDiagnosticEnabled;
  }

  function recordSubsystem(name, elapsedMs) {
    const key = String(name || 'unnamed');
    const value = Math.max(0, Number(elapsedMs) || 0);
    const prev = perfState.subsystem.get(key) || { avg: value, max: value, samples: 0 };
    prev.avg = prev.samples ? prev.avg * 0.9 + value * 0.1 : value;
    prev.max = Math.max(prev.max, value);
    prev.samples += 1;
    perfState.subsystem.set(key, prev);
    return value;
  }

  // A real snapshot showed 'gameLoop total' at 31.77ms against an 82.45ms
  // frame -- more than half the per-frame cost happens somewhere OUTSIDE
  // gameLoop's own call graph entirely. This codebase has ~70 other files
  // that each run their own independent, self-perpetuating
  // requestAnimationFrame loop, any of which could be that missing time.
  // Rather than instrument each candidate by hand one at a time, wrap
  // requestAnimationFrame itself so every callback's own cost shows up
  // automatically.
  //
  // First version of this grouped by callback FUNCTION IDENTITY (a WeakMap
  // keyed on the callback itself). That backfired: real snapshots showed
  // dozens of distinct "rAF: anonymous#1240", "anonymous#3376", etc. --
  // something is creating a BRAND NEW anonymous closure and scheduling it
  // fresh very often (a "schedule the next tick with a throwaway arrow
  // function" pattern, common across this codebase's many debounced
  // "queueRefresh"-style helpers), so identity-based grouping just gives
  // every single occurrence its own one-sample bucket -- exactly the
  // opposite of useful, since it can't tell us whether 40 different call
  // sites each fired once, or one call site fired 40 times.
  //
  // Group by CALL SITE instead: capture a stack trace at the moment
  // requestAnimationFrame(callback) is invoked (not when the callback later
  // runs), and key on the first stack frame outside this file. That's
  // stable across every distinct closure a given line of code produces, so
  // the overlay now answers "which file/line is responsible" directly
  // instead of "here are N unrelated-looking one-off timings."
  function callSiteLabel() {
    const stack = new Error().stack;
    if (!stack) return 'unknown call site';
    const lines = stack.split('\n').slice(1); // Drop the "Error" header line.
    for (const line of lines) {
      if (line.includes('js/performance-debug.js')) continue; // Skip this module's own frames.
      // Script URLs here carry a cache-busting query string (e.g.
      // ".../item-arch-category-colors.js?v=20261024h1ebee67:453:23"), so the
      // line:column numbers sit after "?...", not immediately after ".js".
      const match = line.match(/([\w-]+\.js)(?:\?[^:()\s]*)?:(\d+):(\d+)/);
      if (match) return `${match[1]}:${match[2]}`;
      const trimmed = line.trim();
      if (trimmed) return trimmed.slice(0, 60);
    }
    return 'unknown call site';
  }

  // Lunge-only attribution reuses the existing wrappers, not the live profiler.
  const CALLBACK_MIN_MS=2, CALLBACK_LIMIT=256, CALLBACK_STACKS_PER_SECOND=12;
  const callbackRecent=[],callbackLabels=new WeakMap(); // Bounded spans; weak callback identity labels.
  let callbackEvictedThrough=-Infinity,callbackEpoch=0,callbackStackWindow=-Infinity,callbackStacks=0;
  let callbackTimeoutRestore=null; // One-shot timer hook is installed only while armed.
  function callbackRecording(){return hitchEnabled&&hitchMode==='lunge'&&hitch.area!==null&&!hitchSuspended();}
  function callbackLabel(callback){
    const cached=callbackLabels.get(callback);
    if(cached!==undefined)return cached;
    const now=performance.now();
    if(now-callbackStackWindow>=1000){callbackStackWindow=now;callbackStacks=0;}
    if(callbackStacks>=CALLBACK_STACKS_PER_SECOND)return callback.name?'function '+callback.name:'unattributed closure (stack budget)';
    callbackStacks++;
    const label=callSiteLabel();
    const end=performance.now();
    if(end-now>=CALLBACK_MIN_MS)recordCallbackSpan('recorder: callback label',now,end);
    callbackLabels.set(callback,label);
    return label;
  }
  function resetCallbackEvidence(){
    callbackRecent.length=0;callbackEvictedThrough=-Infinity;callbackEpoch++;
    callbackStackWindow=-Infinity;callbackStacks=0;
  }
  function attachCallbackSpan(report,span){
    const evidence=gapEvidenceByReport.get(report);
    if(!evidence||report.captureBuild?.callbackAttribution!==true)return;
    const end=report.timeline.recoveryEnded==='pending'?Math.max(evidence.end,span.endMs):evidence.end;
    if(span.startMs>=end||span.endMs<=evidence.start)return;
    if(evidence.callbacks.length>=CALLBACK_LIMIT){evidence.callbackTruncated=true;return;}
    evidence.callbacks.push(span);
  }
  function recordCallbackSpan(label,start,end){
    if(!callbackRecording()||end-start<CALLBACK_MIN_MS)return;
    const span={label:String(label).slice(0,160),startMs:start,endMs:end}; // No retained closures, arguments or DOM nodes.
    callbackRecent.push(span);
    if(callbackRecent.length>CALLBACK_LIMIT){
      const removed=callbackRecent.shift();
      callbackEvictedThrough=Math.max(callbackEvictedThrough,removed.endMs);
    }
    for(const report of hitchHistory)if(report.area===hitch.area)attachCallbackSpan(report,span);
  }
  function runProfiledCallback(kind,label,callback,self,args){
    const profile=profilerEnabled,record=callbackRecording();
    if(!profile&&!record)return callback.apply(self,args);
    const epoch=callbackEpoch,previous=hitchTimingPrevious,start=performance.now();
    try{return callback.apply(self,args);}
    finally{
      const end=performance.now();
      try{
        if(profile)recordSubsystem(kind+': '+label,end-start);
        // Main scheduler RAF is already measured by its exclusive observer.
        if(record&&epoch===callbackEpoch&&!(kind==='rAF'&&previous!==hitchTimingPrevious))
          recordCallbackSpan(kind+': '+label,start,end);
      }catch(_){} // Never replace a callback's exception with a diagnostic error.
    }
  }
  function installCallbackTimeout(){
    if(callbackTimeoutRestore||typeof root.setTimeout!=='function')return;
    const native=root.setTimeout;
    function profiledTimeout(callback,delay,...args){
      if(typeof callback!=='function'||!callbackRecording())return native.call(root,callback,delay,...args);
      const label=callbackLabel(callback);
      return native.call(root,function hobunjiTimedTimeout(...cbArgs){
        return runProfiledCallback('setTimeout',label,callback,this,cbArgs);
      },delay,...args);
    }
    root.setTimeout=profiledTimeout;
    callbackTimeoutRestore=()=>{if(root.setTimeout===profiledTimeout)root.setTimeout=native;callbackTimeoutRestore=null;};
  }

  function installRafProfiler() {
    const nativeRaf = root.requestAnimationFrame;
    if (typeof nativeRaf !== 'function' || nativeRaf.__hobunjiRafProfiled) return;
    const boundNativeRaf = nativeRaf.bind(root);
    // Unlike setInterval/MutationObserver (which only ever need their label
    // once, at schedule/construction time), requestAnimationFrame's own API
    // forces a fresh call every single frame for every self-rescheduling
    // loop -- game.js's own gameLoop included. That originally meant a
    // brand-new new Error().stack capture (genuinely expensive: real stack
    // unwinding, not just sampling) on every one of those calls, for every
    // frame, for as long as the profiler is on. A real DevTools recording
    // during this investigation showed "Profiling overhead" alone eating
    // 56% of total time -- this instrumentation had become a bigger cost
    // than anything it was trying to measure. Since a persistent
    // self-rescheduling loop passes the SAME function reference to
    // requestAnimationFrame every time, its call site can never change
    // between calls, so it's cached by callback identity here and the stack
    // is only ever captured once per distinct callback (still once per call
    // for the genuinely-fresh-closure-per-frame patterns noted below, same
    // as before -- no regression there, just no more needless recapture for
    // the common persistent-function case).
    const rafLabelCache = new WeakMap();
    function profiledRequestAnimationFrame(callback) {
      if (typeof callback !== 'function') return boundNativeRaf(callback);
      if (!profilerEnabled && !callbackRecording()) return boundNativeRaf(callback);
      let label = rafLabelCache.get(callback);
      if (label === undefined) {
        label = profilerEnabled ? callSiteLabel() : callbackLabel(callback); // Lunge-only closures share a capped stack budget.
        if(profilerEnabled||callbackLabels.has(callback))rafLabelCache.set(callback,label);
      }
      return boundNativeRaf(function hobunjiTimedRafCallback(...args) {
        return runProfiledCallback('rAF',label,callback,this,args);
      });
    }
    profiledRequestAnimationFrame.__hobunjiRafProfiled = true;
    root.requestAnimationFrame = profiledRequestAnimationFrame;
  }

  // A real snapshot showed 'gameLoop total' fully explained by its own
  // nested breakdown, and every rAF: call site combined added up to under
  // 10ms -- yet 'outside gameLoop' was still ~59ms. That rules out
  // requestAnimationFrame-scheduled work as the remaining cost. This
  // codebase has ~24 separate files that each attach their own
  // MutationObserver to document.body or document.documentElement with
  // subtree:true (catalogued earlier in this investigation; two of them --
  // inventory-ui.js's menu-readability scan and controller-ui-nav.js's
  // per-frame panel-visibility check -- were already confirmed and fixed as
  // real bugs). MutationObserver callbacks run as microtasks, not through
  // requestAnimationFrame, so installRafProfiler above can't see them at
  // all. Same fix, same reasoning: wrap the MutationObserver constructor
  // itself so every observer's callback is timed automatically and
  // attributed to whichever file constructed it, instead of auditing the
  // remaining ~22 files one at a time.
  function installMutationObserverProfiler() {
    const NativeMutationObserver = root.MutationObserver;
    if (typeof NativeMutationObserver !== 'function' || NativeMutationObserver.__hobunjiMoProfiled) return;
    function ProfiledMutationObserver(callback) {
      if (typeof callback !== 'function') return new NativeMutationObserver(callback);
      const label = callSiteLabel(); // Captured at construction time -- stable for this observer's entire lifetime, unlike the per-call rAF label.
      return new NativeMutationObserver(function hobunjiTimedMutationCallback(...args) {
        return runProfiledCallback('MutationObserver',label,callback,this,args);
      });
    }
    ProfiledMutationObserver.prototype = NativeMutationObserver.prototype;
    Object.setPrototypeOf(ProfiledMutationObserver, NativeMutationObserver);
    Object.defineProperty(ProfiledMutationObserver, '__hobunjiMoProfiled', { value: true });
    root.MutationObserver = ProfiledMutationObserver;
  }

  // requestAnimationFrame and MutationObserver were both ruled out as the
  // dominant "outside gameLoop" cost (their combined totals never exceeded
  // ~20-25ms even on the worst real samples), but there's a third,
  // completely separate scheduling mechanism neither of those wrappers can
  // see: setInterval. A repo-wide search turned up 71 setInterval call
  // sites across 63 files -- periodic polling loops, retry timers, UI
  // refreshers -- none of them requestAnimationFrame-based, so none of them
  // were ever instrumented. Several fire as often as every 50-100ms, which
  // at this game's actual frame times (100-190ms on the worst samples) is
  // effectively "every frame or two." Same call-site-labeling approach as
  // MutationObserver above: each setInterval() call creates one persistent
  // timer reusing the same callback forever, so labeling at the scheduling
  // call site (not per-invocation) is both stable and cheap.
  function installSetIntervalProfiler() {
    const nativeSetInterval = root.setInterval;
    if (typeof nativeSetInterval !== 'function' || nativeSetInterval.__hobunjiIntervalProfiled) return;
    const boundNativeSetInterval = nativeSetInterval.bind(root);
    function profiledSetInterval(callback, delay, ...args) {
      if (typeof callback !== 'function') return boundNativeSetInterval(callback, delay, ...args);
      const label = callSiteLabel();
      return boundNativeSetInterval(function hobunjiTimedIntervalCallback(...cbArgs) {
        return runProfiledCallback('setInterval',label,callback,this,cbArgs);
      }, delay, ...args);
    }
    profiledSetInterval.__hobunjiIntervalProfiled = true;
    root.setInterval = profiledSetInterval;
  }

  function makeCheckboxRow(id, labelText, checked, title = '') {
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0;cursor:pointer;font-size:12px';
    if (title) row.title = title;
    const text = document.createElement('span');
    text.textContent = labelText;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = id;
    input.checked = !!checked;
    row.append(text, input);
    return { row, input };
  }

  // Live Southern Cloud Forest tuning lives entirely inside the Debug pane.
  // Nothing is persisted: a reload always returns to the authored game values.
  const CLOUD_FOREST_FALLBACKS = Object.freeze({
    cullRadius: 34,
    fogDensity: 0.055,
    mistRadius: 34,
    innerOpacity: 0.14,
    middleOpacity: 0.26,
    outerOpacity: 0.46,
  });
  const cloudForestDev = {
    enabled: false,
    originals: null,
    values: { ...CLOUD_FOREST_FALLBACKS }, // Used by the live override hook and slider labels.
    hookRetries: 0,
  };

  function getCloudForestZone() {
    try {
      if (typeof EXTERIOR_ZONES !== 'undefined') return EXTERIOR_ZONES?.map_southern_cloud_forest || null;
    } catch (_) {}
    return root.EXTERIOR_ZONES?.map_southern_cloud_forest || null;
  }

  function getDevActiveScene() {
    try {
      if (typeof getActiveScene === 'function') return getActiveScene();
    } catch (_) {}
    return root.WorldRenderPipeline?.getActiveScene?.() || null;
  }

  function getCloudForestMistLayers(scene = getDevActiveScene()) {
    const group = scene?.getObjectByName?.('cloud_forest_mist_cylinders');
    if (!group) return [];
    return [...group.children]
      .filter(child => /^cloud_forest_mist_\d+$/.test(child?.name || ''))
      .sort((a, b) => Number(a.name.split('_').pop()) - Number(b.name.split('_').pop()));
  }

  function captureCloudForestOriginals() {
    if (cloudForestDev.originals) return cloudForestDev.originals;
    const zone = getCloudForestZone();
    const cullRadius = Number(zone?.vegCullRadiusTiles);
    const fogDensity = Number(zone?.fogDensity);
    cloudForestDev.originals = {
      cullRadius: Number.isFinite(cullRadius) ? cullRadius : CLOUD_FOREST_FALLBACKS.cullRadius,
      fogDensity: Number.isFinite(fogDensity) ? fogDensity : CLOUD_FOREST_FALLBACKS.fogDensity,
      mistRadius: Number.isFinite(cullRadius) ? cullRadius : CLOUD_FOREST_FALLBACKS.mistRadius,
      innerOpacity: CLOUD_FOREST_FALLBACKS.innerOpacity,
      middleOpacity: CLOUD_FOREST_FALLBACKS.middleOpacity,
      outerOpacity: CLOUD_FOREST_FALLBACKS.outerOpacity,
    };
    cloudForestDev.values = { ...cloudForestDev.originals };
    return cloudForestDev.originals;
  }

  function cloudForestIsActive() {
    try { return root.CloudForestFog?.getDebugState?.().active === true; }
    catch (_) { return false; }
  }

  function applyCloudForestDevOverrides() {
    if (!cloudForestDev.enabled) return;
    const values = cloudForestDev.values;
    const zone = getCloudForestZone();
    if (zone) {
      zone.vegCullRadiusTiles = values.cullRadius;
      zone.fogDensity = values.fogDensity;
    }
    if (!cloudForestIsActive()) return;
    const scene = getDevActiveScene();
    if (scene?.fog?.isFogExp2) scene.fog.density = values.fogDensity;
    const layers = getCloudForestMistLayers(scene);
    if (layers[0]?.material) layers[0].material.opacity = values.innerOpacity;
    if (layers[1]?.material) layers[1].material.opacity = values.middleOpacity;
    if (layers[2]?.material) {
      layers[2].material.opacity = values.outerOpacity;
      layers[2].scale.x = values.mistRadius;
      layers[2].scale.z = values.mistRadius;
    }
  }

  function installCloudForestFogHook() {
    const api = root.CloudForestFog;
    if (!api || typeof api.update !== 'function') {
      if (cloudForestDev.hookRetries++ < 40) setTimeout(installCloudForestFogHook, 250);
      return false;
    }
    if (api.update.__hobunjiCloudForestDevOriginal) return true;
    const original = api.update;
    api.update = function hobunjiCloudForestDevUpdate(...args) {
      const result = original.apply(this, args);
      applyCloudForestDevOverrides();
      return result;
    };
    api.update.__hobunjiCloudForestDevOriginal = original;
    return true;
  }

  function cloudForestValueText(key, value) {
    if (key === 'fogDensity') return Number(value).toFixed(3);
    if (key.endsWith('Opacity')) return Number(value).toFixed(2);
    return `${Number(value).toFixed(0)} tiles`;
  }

  function updateCloudForestDevStatus() {
    const status = document.getElementById('cloudForestDevStatus');
    if (!status) return;
    if (!cloudForestDev.enabled) {
      status.textContent = 'Using authored game values. Move any slider to enable a temporary live override.';
      return;
    }
    const originalRadius = Math.max(0.001, cloudForestDev.originals?.cullRadius || CLOUD_FOREST_FALLBACKS.cullRadius);
    const areaPct = Math.round((cloudForestDev.values.cullRadius ** 2) / (originalRadius ** 2) * 100);
    status.textContent = `Live override active · tree-load circle ≈ ${areaPct}% of the authored area.`;
  }

  function makeCloudForestRangeRow(key, labelText, min, max, step) {
    const row = document.createElement('label');
    row.style.cssText = 'display:grid;grid-template-columns:minmax(112px,1fr) minmax(120px,1.5fr) 62px;align-items:center;gap:8px;padding:5px 0;font-size:11px';
    const label = document.createElement('span');
    label.textContent = labelText;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(cloudForestDev.values[key]);
    input.id = `cloudForestDev_${key}`;
    input.style.cssText = 'width:100%;min-width:0;touch-action:pan-y';
    const value = document.createElement('span');
    value.id = `cloudForestDev_${key}_value`;
    value.style.cssText = 'text-align:right;font:10px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;opacity:.82';
    value.textContent = cloudForestValueText(key, cloudForestDev.values[key]);
    input.addEventListener('input', () => {
      cloudForestDev.values[key] = Number(input.value); // Read by applyCloudForestDevOverrides after each fog update.
      cloudForestDev.enabled = true;
      value.textContent = cloudForestValueText(key, cloudForestDev.values[key]);
      installCloudForestFogHook();
      applyCloudForestDevOverrides();
      updateCloudForestDevStatus();
    });
    row.append(label, input, value);
    return row;
  }

  function syncCloudForestDevInputs() {
    for (const key of Object.keys(cloudForestDev.values)) {
      const input = document.getElementById(`cloudForestDev_${key}`);
      const value = document.getElementById(`cloudForestDev_${key}_value`);
      if (input) input.value = String(cloudForestDev.values[key]);
      if (value) value.textContent = cloudForestValueText(key, cloudForestDev.values[key]);
    }
    updateCloudForestDevStatus();
  }

  function resetCloudForestDevOverrides() {
    const originals = captureCloudForestOriginals();
    cloudForestDev.enabled = false;
    cloudForestDev.values = { ...originals };
    const zone = getCloudForestZone();
    if (zone) {
      zone.vegCullRadiusTiles = originals.cullRadius;
      zone.fogDensity = originals.fogDensity;
    }
    if (cloudForestIsActive()) {
      const scene = getDevActiveScene();
      if (scene?.fog?.isFogExp2) scene.fog.density = originals.fogDensity;
      const layers = getCloudForestMistLayers(scene);
      if (layers[0]?.material) layers[0].material.opacity = originals.innerOpacity;
      if (layers[1]?.material) layers[1].material.opacity = originals.middleOpacity;
      if (layers[2]?.material) {
        layers[2].material.opacity = originals.outerOpacity;
        layers[2].scale.x = originals.mistRadius;
        layers[2].scale.z = originals.mistRadius;
      }
    }
    syncCloudForestDevInputs();
    log('[CloudForestDev] Restored authored fog and vegetation-cull values.', 'info', 'foliage');
  }

  function installCloudForestTuningUI() {
    if (document.getElementById('cloudForestDevTuning')) return;
    const pane = document.getElementById('mpDebug');
    const column = pane?.firstElementChild;
    if (!column) return;
    captureCloudForestOriginals();

    const details = document.createElement('details');
    details.id = 'cloudForestDevTuning';
    details.style.cssText = 'flex:0 0 auto;margin:0 12px 6px;padding:7px 10px;border:1px solid rgba(125,211,252,.24);border-radius:8px;background:rgba(2,10,18,.34);max-height:42vh;overflow:auto';
    const summary = document.createElement('summary');
    summary.textContent = '☁ Cloud Forest performance tuning';
    summary.style.cssText = 'cursor:pointer;font-size:11px;font-weight:800;color:#bae6fd;user-select:none';
    details.appendChild(summary);

    const status = document.createElement('div');
    status.id = 'cloudForestDevStatus';
    status.style.cssText = 'font-size:10px;line-height:1.35;opacity:.68;margin:7px 0 4px';
    details.appendChild(status);
    details.appendChild(makeCloudForestRangeRow('cullRadius', 'Vegetation load radius', 10, 40, 1));
    details.appendChild(makeCloudForestRangeRow('fogDensity', 'FogExp2 density', 0.015, 0.120, 0.001));
    details.appendChild(makeCloudForestRangeRow('mistRadius', 'Outer mist radius', 8, 40, 1));
    details.appendChild(makeCloudForestRangeRow('innerOpacity', 'Inner mist opacity', 0, 1, 0.01));
    details.appendChild(makeCloudForestRangeRow('middleOpacity', 'Middle mist opacity', 0, 1, 0.01));
    details.appendChild(makeCloudForestRangeRow('outerOpacity', 'Outer mist opacity', 0, 1, 0.01));

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;justify-content:flex-end;gap:6px;margin-top:6px';
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = 'Reset authored values';
    reset.style.cssText = 'font-size:10px;padding:3px 8px;border-radius:6px;border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.07);color:#d1d5db;cursor:pointer';
    reset.addEventListener('click', resetCloudForestDevOverrides);
    actions.appendChild(reset);
    details.appendChild(actions);

    const header = column.firstElementChild;
    if (header?.nextSibling) column.insertBefore(details, header.nextSibling);
    else column.appendChild(details);
    updateCloudForestDevStatus();
  }

  function syncDebugSettingsUI() {
    const state = root.DebugCategories?.getState?.();
    if (!state) return;
    const master = document.getElementById('settingDebugMaster');
    if (master) master.checked = state.master !== false;
    for (const category of root.DebugCategories.categories || []) {
      const input = document.getElementById(`settingDebugCat_${category}`);
      if (input) input.checked = state.categories[category] !== false;
    }
  }

  function installSettingsUI() {
    const fpsInput = document.getElementById('settingFpsCounter');
    if (fpsInput && !fpsInput.dataset.hobunjiPerfBound) {
      fpsInput.dataset.hobunjiPerfBound = '1';
      fpsInput.checked = fpsEnabled;
      fpsInput.addEventListener('change', () => setFpsEnabled(fpsInput.checked));
    }
    const fpsCounter = document.getElementById('fpsCounter');
    if (fpsCounter) fpsCounter.style.display = fpsEnabled ? 'block' : 'none';
    if (document.getElementById('hobunjiPerfDebugSettings')) return;
    const anchor = fpsInput?.closest('label') || fpsInput?.parentElement;
    if (!anchor?.parentElement) return;

    const box = document.createElement('div');
    box.id = 'hobunjiPerfDebugSettings';
    box.setAttribute('data-dev-only', '');
    box.style.cssText = 'margin:8px 0 4px;padding:9px 10px;border:1px solid rgba(255,255,255,.13);border-radius:8px;background:rgba(0,0,0,.12)';
    const title = document.createElement('div');
    title.textContent = 'Performance & diagnostics';
    title.style.cssText = 'font-size:11px;font-weight:800;letter-spacing:.35px;text-transform:uppercase;opacity:.72;margin-bottom:4px';
    box.appendChild(title);

    const perf = makeCheckboxRow('settingPerfProfiler', 'Performance Profiler', profilerEnabled,
      'Native render CPU time per pass, draw calls, triangles, resource counts, long tasks, and a once-per-second visible-geometry breakdown. Profiling has overhead, so this is off by default.');
    perf.input.addEventListener('change', () => setProfilerEnabled(perf.input.checked));
    box.appendChild(perf.row);
    const frameHint = document.createElement('div'); // Mobile instructions for the new forced-layout attribution in the existing copyable report.
    frameHint.textContent = 'Profiler records long frames, the browser style/layout-to-frame-end phase (also includes later rendering), and scripts forcing synchronous style/layout. Close the menu and stand still before Copy current. These are not DevTools Recalculate Style totals.';
    frameHint.style.cssText = 'font-size:10px;line-height:1.35;opacity:.7;margin:2px 0 8px';
    box.appendChild(frameHint);

    const npcCull = makeCheckboxRow('settingNpcViewCull', 'Cull completely off-camera NPC visuals', root.NpcViewFrustumCull?.enabled !== false,
      'Camera-frustum culling for complete NPC visual rigs, including the normally uncullable skinned portrait, hands, feet and pants. Schedules, movement and social AI remain active. Default on; switch off to A/B the visual cost without changing NPC behavior.');
    npcCull.input.addEventListener('change', () => root.NpcViewFrustumCull?.setEnabled?.(npcCull.input.checked));
    box.appendChild(npcCull.row);
    const actorRender = makeCheckboxRow('settingActorRenderCull', 'Cull invisible NPC and enemy rigs', root.ActorRenderOcclusion?.snapshot?.()?.enabled !== false,
      'Skips whole character rigs only during drawing, preserving all AI, combat, schedules, interaction, outlines and 3x3-tile weapon x-ray. Camera frustum is always safe; WebGL2 can additionally skip fully covered characters after multiple asynchronous tests. Disable to A/B at the same camera angle.');
    actorRender.input.addEventListener('change', () => root.ActorRenderOcclusion?.setEnabled?.(actorRender.input.checked));
    box.appendChild(actorRender.row);
    const gpuOcclusion = makeCheckboxRow('settingGpuActorOcclusion', 'Use GPU cover checks for hidden actors', root.ActorRenderOcclusion?.snapshot?.()?.gpuEnabled !== false,
      'WebGL2 only: asynchronously checks a conservatively oversized NPC/enemy bounding volume against existing scene depth, without readPixels or a GPU stall. Covers actors obscured by buildings and other opaque objects. Turn off to compare GPU query overhead while preserving simple frustum culling.');
    gpuOcclusion.input.addEventListener('change', () => root.ActorRenderOcclusion?.setGpuEnabled?.(gpuOcclusion.input.checked));
    box.appendChild(gpuOcclusion.row);
    const npcHidden = makeCheckboxRow('settingNpcHideVisuals', 'Hide ALL NPC visuals (diagnostic ONLY)', root.NpcViewFrustumCull?.diagnosticHideAll === true,
      'Temporarily hides only scheduled NPC render rigs, not their AI, movement or collision. Close this menu and compare FPS at the SAME camera angle, then turn it off. NPCs remain interactive but invisible while this diagnostic is enabled.');
    npcHidden.input.addEventListener('change', () => root.NpcViewFrustumCull?.setDiagnosticHideAll?.(npcHidden.input.checked));
    box.appendChild(npcHidden.row);

    // Developer-only live A/B control: player, NPC, painted animal head skins and flying-perch meshes share the per-axis percentage; pants stay independent.
    const portraitBudget = root.PNGPlaneAvatar?.meshBudget;
    if (portraitBudget?.setPortraitDensityPercent) {
      const densityRow = document.createElement('div');
      densityRow.setAttribute('data-dev-only', '');
      densityRow.style.cssText = 'padding:8px 0;border-top:1px solid rgba(255,255,255,.08)';
      const densityLabel = document.createElement('label');
      densityLabel.htmlFor = 'settingPortraitMeshDensity';
      densityLabel.style.cssText = 'display:block;font-size:12px;font-weight:600';
      const densitySlider = document.createElement('input');
      densitySlider.id = 'settingPortraitMeshDensity';
      densitySlider.type = 'range';
      densitySlider.min = '20';
      densitySlider.max = '100';
      densitySlider.step = '5';
      densitySlider.value = String(portraitBudget.portraitDensityPercent());
      densitySlider.style.cssText = 'display:block;width:100%;margin:7px 0;touch-action:pan-x';
      densitySlider.setAttribute('aria-label', 'Player NPC and animal deformation mesh subdivisions, percent per axis');
      const densityStatus = document.createElement('div');
      densityStatus.style.cssText = 'font-size:10px;line-height:1.4;opacity:.75';
      const densityHelp = document.createElement('div');
      densityHelp.textContent = `Retessellates existing player, NPC and enemy portraits, painted animal head rigs, and flying-animal perches without replacing poses or textures. Plain animal cards already use two triangles; pants remain independent. Resets to ${portraitBudget.defaultPortraitDensityPercent}% on leaving Dev Mode.`;
      densityHelp.style.cssText = 'font-size:10px;line-height:1.4;opacity:.7;margin-top:4px';
      let pendingDensityUpdate = 0; // Debounces potentially expensive live GPU geometry swaps during touch dragging.
      function updateDensityLabel() {
        const snapshot = portraitBudget.portraitDensityDebug();
        densityLabel.textContent = `Portrait + animal density: ${densitySlider.value}% per axis`;
        densityStatus.textContent = `Player ${snapshot.player.segmentsX}×${snapshot.player.segmentsY} (${snapshot.player.segmentsX * snapshot.player.segmentsY * 4} triangles) · NPC ${snapshot.npc.segmentsX}×${snapshot.npc.segmentsY} (${snapshot.npc.segmentsX * snapshot.npc.segmentsY * 4} triangles) · ${snapshot.animalFaces} animal head faces · ${snapshot.tracked} live skins tracked · ${snapshot.croppedMeshes ?? 0} cropped · ${snapshot.savedTriangles ?? 0} triangles saved · ${snapshot.coverageExpansions ?? 0} coverage expansions · upload checks ${((snapshot.coverageCheckMs || 0) / Math.max(1, snapshot.coverageChecks || 0)).toFixed(2)} ms avg`;
      }
      function applyDensity() {
        if (pendingDensityUpdate) { clearTimeout(pendingDensityUpdate); pendingDensityUpdate = 0; }
        portraitBudget.setPortraitDensityPercent(Number(densitySlider.value));
        updateDensityLabel();
      }
      densitySlider.addEventListener('input', () => {
        densityLabel.textContent = `Portrait + animal density: ${densitySlider.value}% per axis (applying…)`;
        if (pendingDensityUpdate) clearTimeout(pendingDensityUpdate);
        pendingDensityUpdate = setTimeout(applyDensity, 100);
      });
      densitySlider.addEventListener('change', applyDensity); // Guaranteed final value even if a drag finishes before the timer.
      root.addEventListener('hobunji:portrait-density-changed', () => {
        densitySlider.value = String(portraitBudget.portraitDensityPercent());
        updateDensityLabel();
      }); // Also reflects the automatic reset when developer mode is disabled.
      root.addEventListener('hobunji:player-mesh-budget-changed', updateDensityLabel); // Player may opt into NPC mesh density without changing the developer slider.
      densityRow.append(densityLabel, densitySlider, densityStatus, densityHelp);
      box.appendChild(densityRow);
      const wireframe = makeCheckboxRow('settingPortraitMeshWireframe', 'Show skinned portrait wireframe', portraitBudget.wireframeEnabled(),
        'Developer-only full-plane cyan wireframe replaces textured player, NPC, enemy and painted animal-head skins; split pet layers are hidden temporarily. Flying-animal rigid cards keep their normal materials. Turn off to restore all original materials.');
      wireframe.input.addEventListener('change', () => portraitBudget.setPortraitWireframeEnabled(wireframe.input.checked));
      root.addEventListener('hobunji:portrait-wireframe-changed', () => {
        wireframe.input.checked = portraitBudget.wireframeEnabled();
      });
      box.appendChild(wireframe.row);
      updateDensityLabel();
    }

    const livestockTrace = makeCheckboxRow('settingTraceLivestockCallers', 'Trace livestock callers (expensive)', traceLivestockCallers,
      'Captures a stack for livestock reads while Performance Profiler is enabled. Off on every reload; leave off for normal performance measurements.'); // Mobile-accessible opt-in for the nursery caller investigation.
    livestockTrace.input.addEventListener('change', () => { traceLivestockCallers = livestockTrace.input.checked; });
    box.appendChild(livestockTrace.row);

    const backdropBlur = makeCheckboxRow('settingDisableBackdropBlur', 'Disable backdrop blur (diagnostic)', backdropBlurDisabled,
      'Menus use backdrop-filter: blur() to frost the game world behind them, including #menuPanel at blur(24px). Closed panels stay in the page at opacity:0 rather than display:none (so they can fade in/out), and opacity does not let the browser skip the blur\'s compositing cost -- it can keep re-blurring the animating scene behind an invisible panel every frame. This removes every blur on the page so you can check its real FPS impact directly. Visual-only: menus still work, they just render sharp instead of frosted.');
    backdropBlur.input.addEventListener('change', () => setBackdropBlurDisabled(backdropBlur.input.checked));
    box.appendChild(backdropBlur.row);

    const forceHiddenPanels = makeCheckboxRow('settingForceHiddenPanels', 'Force display:none on closed panels (diagnostic)', forceHiddenPanelsEnabled,
      '#menuPanel and #houseLayoutModal stay mounted at opacity:0 (not display:none) while closed, so their open/close animation has something to transition. Unlike the blur toggle above, this tests DOM style/layout recalculation cost rather than paint/composite cost: a large closed panel\'s subtree can still force the browser to redo layout work whenever anything inside it mutates, even fully invisible and unblurred. This forces real display:none on those two panels while closed (no fade transition while it\'s on) so you can check the FPS impact directly.');
    forceHiddenPanels.input.addEventListener('change', () => setForceHiddenPanelsEnabled(forceHiddenPanels.input.checked));
    box.appendChild(forceHiddenPanels.row);

    const gpuSync = makeCheckboxRow('settingGpuSyncDiagnostic', 'Force GPU sync each frame (diagnostic, has real overhead)', gpuSyncDiagnosticEnabled,
      'Every render/held-overlay timing above only measures how long the CPU took to issue that frame\'s draw calls, not how long the GPU actually took to execute them -- WebGL is asynchronous. This forces a full GPU pipeline flush once per frame (via a 1x1 readPixels) and times that flush as "GPU sync (forced readPixels)", revealing real GPU completion time. This itself adds real overhead by defeating CPU/GPU pipelining, so only turn it on long enough to get one reading, then off again.');
    gpuSync.input.addEventListener('change', () => setGpuSyncDiagnosticEnabled(gpuSync.input.checked));
    box.appendChild(gpuSync.row);

    // Flashes a button's own label as inline feedback (e.g. "Copied!") and
    // reverts it after a moment — deliberate alternative to log()/__farmLog
    // for this whole cache-snapshot section, so neither a manual snapshot
    // nor an automatic low-FPS one ever spams the regular in-game
    // diagnostic log; see updateLagSnapshotStatusUI for the other feedback
    // channel (the status line below).
    function flashButtonLabel(btn, text, revertMs = 1500) {
      const original = btn.dataset.originalLabel || btn.textContent;
      btn.dataset.originalLabel = original;
      btn.textContent = text;
      setTimeout(() => { btn.textContent = btn.dataset.originalLabel || original; }, revertMs);
    }

    const cacheBtnRow = document.createElement('div');
    cacheBtnRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0';
    const cacheBtnLabel = document.createElement('span');
    cacheBtnLabel.textContent = 'Performance snapshot';
    cacheBtnLabel.style.fontSize = '12px';
    cacheBtnLabel.title = 'Copies one JSON snapshot containing area/time/day-night phase, Harlyao state and render complexity, live GPU counts, profiler timings (when enabled), render adapters, wilderness LOD, caches, and storage. Manual only; automatic cache scans are disabled.';
    const cacheBtn = document.createElement('button');
    cacheBtn.type = 'button';
    cacheBtn.textContent = 'Copy current';
    cacheBtn.style.cssText = 'font-size:11px;padding:3px 10px;border-radius:6px;cursor:pointer;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.2);color:#d1d5db';
    const reportText = document.createElement('textarea'); // Visible selectable fallback when Android clipboard permissions reject copying.
    reportText.readOnly = true;
    reportText.setAttribute('aria-label', 'Performance report');
    reportText.style.cssText = 'display:none;width:100%;min-height:180px;font:11px monospace;box-sizing:border-box';
    cacheBtn.addEventListener('click', async () => {
      const snap = root.HobunjiCacheAudit?.snapshot?.(); // Includes mobile render policy and the checkpoint retained from before the latest reload.
      if (!snap) { flashButtonLabel(cacheBtn, 'Unavailable'); return; }
      const text = JSON.stringify(snap, null, 2); // Used by both clipboard and the mobile-selectable fallback.
      try {
        const clipboard = root.navigator?.clipboard;
        if (typeof clipboard?.writeText !== 'function') throw new Error('clipboard unavailable');
        await clipboard.writeText(text);
        flashButtonLabel(cacheBtn, 'Copied!');
      } catch (_) {
        reportText.value = text;
        reportText.style.display = 'block';
        reportText.focus();
        reportText.select();
        flashButtonLabel(cacheBtn, 'Report shown');
      }
    });
    cacheBtnRow.append(cacheBtnLabel, cacheBtn);
    box.appendChild(cacheBtnRow);
    box.appendChild(reportText);
    const stabilityNote = document.createElement('div'); // Explains the latest performance changes beside the existing mobile report control.
    stabilityNote.style.cssText = 'font-size:11px;opacity:.8;padding:4px 0';
    stabilityNote.textContent = 'Latest memory update: streamed terrain meshes share reference-counted UV-bake textures and release them with their final chunk owner. Portrait caches remain byte-bounded. Full selected resolution is preserved. Reports include portrait cache bytes, terrain residency, and the previous session checkpoint; a checkpoint alone does not prove a crash.';
    box.appendChild(stabilityNote);

    // perfState.subsystem never resets on its own (each entry is an
    // exponential moving average that only updates when a NEW sample
    // arrives), so a bucket from a diagnostic toggle that's since been
    // switched off -- or from an early, unrepresentative moment like the
    // slow loading screen -- stays frozen and visible in the Timed list
    // forever, indistinguishable at a glance from a currently-active cost.
    // This has already caused real confusion more than once. Clearing the
    // map gives a clean baseline right before a specific A/B comparison.
    const clearTimedBtnRow = document.createElement('div');
    clearTimedBtnRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0';
    const clearTimedBtnLabel = document.createElement('span');
    clearTimedBtnLabel.textContent = 'Clear timed history';
    clearTimedBtnLabel.style.fontSize = '12px';
    clearTimedBtnLabel.title = 'The "Timed" list in the Performance Profiler overlay never resets on its own, so a bucket from a toggle you\'ve since turned off (or from the slow loading screen) can stay frozen and visible indefinitely. This wipes it so the next reading reflects only what happens from now on.';
    const clearTimedBtn = document.createElement('button');
    clearTimedBtn.type = 'button';
    clearTimedBtn.textContent = 'Clear';
    clearTimedBtn.style.cssText = 'font-size:11px;padding:3px 10px;border-radius:6px;cursor:pointer;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.2);color:#d1d5db';
    clearTimedBtn.addEventListener('click', () => {
      perfState.subsystem.clear();
      flashButtonLabel(clearTimedBtn, 'Cleared!');
    });
    clearTimedBtnRow.append(clearTimedBtnLabel, clearTimedBtn);
    box.appendChild(clearTimedBtnRow);

    const hitchToggle = makeCheckboxRow('settingGameplayHitchRecorder', 'Record exceptional FPS drops', hitchEnabled&&hitchMode==='hitch',
      'Opt-in, session-only deep recorder. Captures up to 16 preceding scheduler frames and six recovery frames, movement, camera, render counters, terrain/save events and browser attribution. Profiling adds overhead only while enabled; no cache or storage scans.');
    hitchToggle.input.addEventListener('change', () => setRecorderMode(hitchToggle.input.checked?'hitch':'off'));
    box.appendChild(hitchToggle.row);
    const lungeToggle=makeCheckboxRow('settingLungeRecorder','Record every player lunge',hitchEnabled&&hitchMode==='lunge',
      'Uses the hitch recorder timing lease; captures physical input, accepted lunge, preceding frames and recovery, regardless of FPS.');
    lungeToggle.input.addEventListener('change',()=>setRecorderMode(lungeToggle.input.checked?'lunge':'off'));
    box.appendChild(lungeToggle.row);
    const lagBtnRow = document.createElement('div');
    lagBtnRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0';
    const lagBtnLabel = document.createElement('span');
    lagBtnLabel.textContent = 'Copy hitch / lunge history';
    lagBtnLabel.style.fontSize = '12px';
    lagBtnLabel.title = 'Summary: a few KB of plain text (where the time went, slowest frames, per-lunge lines) that fits in a chat message. Full JSON: every frame row and raw browser evidence; can be megabytes.';
    const btnCss = 'font-size:11px;padding:3px 10px;border-radius:6px;cursor:pointer;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.2);color:#d1d5db';
    const lagBtn = document.createElement('button');
    lagBtn.type = 'button';
    lagBtn.textContent = 'Summary';
    lagBtn.style.cssText = btnCss;
    const lagJsonBtn = document.createElement('button');
    lagJsonBtn.type = 'button';
    lagJsonBtn.textContent = 'Full JSON';
    lagJsonBtn.style.cssText = btnCss+';opacity:.75';
    const hitchText = document.createElement('textarea'); // Local fallback directly beneath hitch controls.
    hitchText.readOnly = true;
    hitchText.setAttribute('aria-label', 'Gameplay hitch report');
    hitchText.style.cssText = reportText.style.cssText;
    const copyHitch = async (button, makeText) => {
      if (!hitchHistory.length) { flashButtonLabel(button, 'None yet'); return; }
      const text = makeText();
      try {
        if (typeof root.navigator?.clipboard?.writeText !== 'function') throw new Error('clipboard unavailable');
        await root.navigator.clipboard.writeText(text);
        flashButtonLabel(button, 'Copied!');
      } catch (_) {
        hitchText.value = text;
        hitchText.style.display = 'block';
        hitchText.focus(); hitchText.select();
        flashButtonLabel(button, 'Report shown');
      }
    };
    lagBtn.addEventListener('click', () => copyHitch(lagBtn, () => summarizeHitchHistory()));
    lagJsonBtn.addEventListener('click', () => copyHitch(lagJsonBtn, () => JSON.stringify(exportHitchHistory()))); // Minified: pretty-printing roughly doubled an already huge export.
    const lagBtns = document.createElement('span');
    lagBtns.style.cssText = 'display:flex;gap:6px';
    lagBtns.append(lagBtn, lagJsonBtn);
    lagBtnRow.append(lagBtnLabel, lagBtns);
    box.appendChild(lagBtnRow);
    box.appendChild(hitchText);

    const lagStatus = document.createElement('div');
    lagStatus.id = 'lagSnapshotStatus';
    lagStatus.style.cssText = 'font-size:10px;opacity:.65;margin:-2px 0 5px';
    box.appendChild(lagStatus);
    updateLagSnapshotStatusUI();

    const baked = readStorage(TREE_MODE_KEY, 'procedural') === 'baked';
    const tree = makeCheckboxRow('settingBakedTrees', 'Baked GLB Trees', baked,
      'On: use docs/assets/models/trees/*.glb. Off: use runtime procedural tree geometry. Changing this reloads the game for a clean comparison.');
    const treeStatus = document.createElement('span');
    treeStatus.id = 'settingBakedTreesStatus';
    treeStatus.style.cssText = 'display:block;font-size:10px;opacity:.65;margin:-2px 0 5px';
    treeStatus.textContent = baked ? 'Mode: baked GLB (procedural fallback on error)' : 'Mode: procedural runtime trees';
    tree.input.addEventListener('change', () => {
      const mode = tree.input.checked ? 'baked' : 'procedural';
      writeStorage(TREE_MODE_KEY, mode);
      try { root.TreeAssetLibrary?.setMode?.(mode); } catch (_) {}
      log(`Tree rendering mode changed to ${mode}; reloading for a clean wilderness rebuild.`, 'info', 'assets');
      treeStatus.textContent = `Mode: ${mode}; reloading…`;
      setTimeout(() => root.location.reload(), 120);
    });
    box.append(tree.row, treeStatus);

    const categoriesApi = root.DebugCategories;
    if (categoriesApi) {
      const details = document.createElement('details');
      details.style.cssText = 'border-top:1px solid rgba(255,255,255,.09);padding-top:6px;margin-top:4px';
      const summary = document.createElement('summary');
      summary.textContent = 'Debug log categories';
      summary.style.cssText = 'cursor:pointer;font-size:12px;font-weight:700';
      details.appendChild(summary);
      const state = categoriesApi.getState();
      const master = makeCheckboxRow('settingDebugMaster', 'Debug logging master', state.master !== false,
        'Stops in-game debug messages before they are retained or rendered. Runtime exceptions still occur normally.');
      master.input.addEventListener('change', () => { categoriesApi.setMaster(master.input.checked); syncDebugSettingsUI(); });
      details.appendChild(master.row);
      const grid = document.createElement('div');
      grid.style.cssText = 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 12px';
      for (const category of categoriesApi.categories || []) {
        const item = makeCheckboxRow(`settingDebugCat_${category}`, category[0].toUpperCase() + category.slice(1), state.categories[category] !== false);
        item.input.addEventListener('change', () => { categoriesApi.setEnabled(category, item.input.checked); syncDebugSettingsUI(); });
        grid.appendChild(item.row);
      }
      details.appendChild(grid);
      box.appendChild(details);
    }

    anchor.insertAdjacentElement('afterend', box);
    // Player-facing (not dev-only): lets the player's own rig use the same lower vertex cap as NPCs, enemies and animals.
    const budgetApi = root.PNGPlaneAvatar?.meshBudget;
    if (budgetApi && !document.getElementById('settingPlayerMeshCap')) {
      const playerCap = makeCheckboxRow('settingPlayerMeshCap', 'Player uses the NPC mesh cap', budgetApi.playerMode() === 'npc',
        'Off (default): your character keeps full mesh detail. On: your character uses the same lower vertex cap as NPCs, enemies and animals, which costs less to draw. Your character is rebuilt when you change this.');
      playerCap.input.addEventListener('change', () => budgetApi.setPlayerMode(playerCap.input.checked ? 'npc' : 'full'));
      anchor.insertAdjacentElement('afterend', playerCap.row);
    }
    syncDebugSettingsUI();
  }

  function checkBakedTreeHealth() {
    if (readStorage(TREE_MODE_KEY, 'baked') === 'procedural') return;
    const library = root.TreeAssetLibrary;
    if (!library) {
      log('[TreeAssets] Baked GLB mode is selected but TreeAssetLibrary did not initialize; procedural trees will be used.', 'warn', 'assets');
      return;
    }
    Promise.resolve(library.preload?.()).then(() => {
      const status = library.status?.();
      if (!status) return;
      const statusEl = document.getElementById('settingBakedTreesStatus');
      if (statusEl) statusEl.textContent = `Mode: baked GLB · ${status.loaded}/${status.expected} loaded${status.failed ? ` · ${status.failed} fallback` : ''}`;
      if (status.failed > 0) log(`[TreeAssets] ${status.failed}/${status.expected} baked tree asset(s) failed; affected variants use procedural fallback.`, 'warn', 'assets');
      else if (status.loaded === status.expected) log(`[TreeAssets] Baked tree mode ready: ${status.loaded}/${status.expected} GLB variants loaded.`, 'info', 'assets');
    }).catch(error => log(`[TreeAssets] Baked tree preload failed: ${error?.message || error}; procedural fallback remains active.`, 'warn', 'assets'));
  }

  // Read the gameplay renderer directly, even when the diagnostic hook is off.
  function getLiveGpuInfo() {
    const info = root.__hobunjiGameRenderer?.info;
    if (!info) return null;
    const frame = root.WorldRenderPipeline?.frameDraws?.();
    return {
      geometries: Number(info.memory?.geometries) || 0,
      textures: Number(info.memory?.textures) || 0,
      // Whole world-frame totals from js/world-render-pipeline.js. info.render alone is the last
      // render() call on WebGL and, on WebGPU, a count that never resets outside three's own loop.
      calls: frame ? frame.draws : Number(info.render?.drawCalls ?? info.render?.calls) || 0,
      triangles: frame ? frame.triangles : Number(info.render?.triangles) || 0,
      renderCalls: frame ? frame.renderCalls : null,
    };
  }

  // Reuse existing timing sites during a short, headless Pixel Probe window.
  // The ordinary profiler flag remains independent: no live overlay, stack
  // unwinding, geometry scan, persisted preference or forced GPU sync is
  // enabled by arming a probe.
  function beginTiming(name) {
    const capture = root.ProbePerformanceCapture;
    const hitchFrame = hitchTimingFrame; // Active only inside a leased scheduler frame.
    if (!profilerEnabled && !capture?.active && !hitchFrame) return null;
    const key = String(name || 'unnamed');
    const probeFrame = capture?.beginTiming?.(key) || null;
    if (!profilerEnabled && !probeFrame && !hitchFrame) return null;
    return { name: key, t: performance.now(), probeFrame, profiler: profilerEnabled, hitchFrame, hitchFrameId: hitchFrame?.id };
  }

  function endTiming(token) {
    if (!token) return 0;
    const ms = performance.now() - token.t;
    if (token.probeFrame) root.ProbePerformanceCapture?.recordTiming?.(token.probeFrame, token.name, ms);
    if (token.profiler) recordSubsystem(token.name, ms);
    if (token.hitchFrame && token.hitchFrame === hitchTimingFrame && token.hitchFrameId === hitchTimingFrame.id) addHitchTiming(hitchTimingFrame.subsystems, token.name, ms, hitchTimingFrame);
    return ms;
  }

  root.PerfProfiler = Object.freeze({
    get traceLivestockCallers() { return profilerEnabled && traceLivestockCallers; },
    isEnabled: () => profilerEnabled,
    isTimingActive: () => profilerEnabled || !!root.ProbePerformanceCapture?.active || !!hitchTimingFrame,
    setEnabled: setProfilerEnabled,
    setFpsEnabled,
    getLiveGpuInfo,
    begin: beginTiming,
    end: endTiming,
    measure(name, fn) {
      const token = beginTiming(name);
      if (!token) return fn();
      try { return fn(); }
      finally { endTiming(token); }
    },
    record(name, elapsed) {
      root.ProbePerformanceCapture?.recordDirect?.(String(name || 'unnamed'), elapsed);
      if (hitchTimingFrame) addHitchTiming(hitchTimingFrame.subsystems, String(name || 'unnamed'), elapsed, hitchTimingFrame);
      return recordSubsystem(name, elapsed);
    },
    snapshot() {
      return {
        fps: perfState.fps,
        frameMs: perfState.frameMs,
        renderCpuMs: perfState.renderSamples ? perfState.renderCpuMs / perfState.renderSamples : 0,
        calls: perfState.calls,
        triangles: perfState.triangles,
        geometries: perfState.geometries,
        textures: perfState.textures,
        geometryCategories: { ...perfState.geometryCategories },
        npcViewCull: root.NpcViewFrustumCull?.snapshot?.() || null, // Mobile-copyable proof of actual cull counts and diagnostic state.
        actorOcclusion: root.ActorRenderOcclusion?.snapshot?.() || null, // Mobile-copyable actor GPU query and frustum statistics.
        scanMs: perfState.scanMs,
        scheduler: schedulerProfileSnapshot(),
        longFrames: longFrameSnapshot(), // Copyable on mobile even when DevTools cannot show a call tree.
        subsystems: Object.fromEntries([...perfState.subsystem.entries()].map(([key,value]) => [key,{...value}]))
      };
    }
  });

  // ── Opt-in relative gameplay hitch recorder ───────────────────────
  const HITCH_ID = 'performance-debug-lag-watch'; // Existing scheduler ownership, disabled until requested.
  const HITCH_LIMIT = 10; // Bounded copied reports.
  const HITCH_EVENT_LIMIT = 64; // Bounded attack journal, even during crowded combat.
  const HITCH_ACTOR_LIMIT = 48; // Maximum detailed rows per actor category.
  const HITCH_WARMUP_MS = 10000; // Establish a local frame-time baseline before detecting outliers.
  const HITCH_COOLDOWN_MS = 5000; // Never capture a burst of consecutive slow frames.
  const HITCH_BROWSER_LIMIT = 64; // Recent primitive browser entries, shared across both APIs.
  const HITCH_BROWSER_REPORT_LIMIT = 8; // Largest overlapping entries per type per report.
  const HITCH_BROWSER_TYPES = ['longtask', 'long-animation-frame']; // Optional independent browser APIs.
  const hitchBrowserObservers = new Map(), hitchBrowserRecent = []; // Bounded native entries for the unfinished interval only; decode only when a hitch matches.
  const HITCH_GAP_EVIDENCE_LIMIT=256; // Bounded browser evidence across the pre-input and recovery windows.
  const gapBrowserRecent=[], gapEvidenceByReport=new WeakMap(); // Bounded native history, decoded to shared primitives only for matching captures.
  let gapBrowserEvictedThrough=-Infinity; // Explicitly flag incomplete coverage rather than guessing causes.
  let hitchBrowserFloor = Infinity, hitchBrowserEvictedThrough = -Infinity; // Reset on scene/menu/visibility transitions.
  let hitchBrowserSupported = {}, hitchBrowserStarted = false; // Availability and lifecycle for the current active gameplay window.
  const HITCH_POST_ID = HITCH_ID + '-post'; // Lightweight end-of-game timing checkpoint.
  let hitchPreAt = null, hitchPreviousStart = null, hitchPreviousMs = null; // Allocation-free previous frame checkpoint.
  const HITCH_TIMING_LIMIT = 192; // Bound distinct names per frame.
  let hitchTimingOff = null, hitchTimingFrame = null, hitchTimingPrevious = null; // Exclusive observer lease and bounded reusable ring.
  const HITCH_PRE_FRAMES = 16, HITCH_POST_FRAMES = 6, HITCH_ACTIVITY_LIMIT = 128; // Fixed history and recovery budgets.
  const hitchTimingSlots = Array.from({length:HITCH_PRE_FRAMES+1}, () => ({id:null,startMs:0,endMs:0,driverMs:null,completed:false,subsystems:new Map(),subscribers:new Map(),omitted:0}));
  let hitchTimingSlot = 0, hitchRecovery = null; // Ring index and the report awaiting recovery frames.
  const hitchActivities = []; // Primitive, bounded producer events; no retained save payloads.
  let hitchObserverMs = 0; // Browser callback processing cost in the current interval.
  let hitchEnabled = false; // Session-only; benchmarks and normal gameplay incur no capture work by default.
  let hitchMode='hitch'; // One shared timing observer; lunge and relative modes are mutually exclusive.
  const LUNGE_LIMIT=24, LUNGE_MAX_FRAMES=90; // Bounded reports and long-duration captures.
  const lungePending=[], lungeRecoveries=[], lungeHeld=new Map(); // Primitive input and accepted-movement records only.
  let lungeInput=null, lungeSequence=0, lungeDropped=0; // Current physical callback and capture sequence.
  let hitchRegistered = false;
  let hitchMenu = null; // Cached menu element; its open state throttles world rendering.
  const hitchHistory = [], hitchEvents = []; // Primitive-only records; no actor or scene references retained.
  const hitch = { area: null, last: null, mean: 0, warm: 0, samples: 0, lastCapture: -Infinity, skip: 0, armed: true, x: null, y: null }; // Baseline and prior observed position, no actor reference.

  function addHitchTiming(map, key, ms, frame) {
    if (!Number.isFinite(ms) || ms < 0) return;
    if (!map.has(key) && map.size >= HITCH_TIMING_LIMIT) { frame.omitted++; return; }
    map.set(key,(map.get(key) || 0)+ms);
  }

  function stopHitchTimings() {
    hitchTimingOff?.(); hitchTimingOff = null;
    clearHitchTimeline('timing observer released');
  }

  function clearHitchTimeline(reason) {
    if (hitchRecovery) hitchRecovery.timeline.recoveryEnded = reason;
    hitchRecovery = null;
    for(const report of lungeRecoveries)report.timeline.recoveryEnded=reason;
    lungeRecoveries.length=0;lungePending.length=0;lungeHeld.clear();lungeInput=null;
    hitchTimingFrame = hitchTimingPrevious = null;
    for (const frame of hitchTimingSlots) { frame.id=null; frame.subsystems.clear(); frame.subscribers.clear(); frame.before=frame.after=frame.camera=frame.draws=frame.counters=frame.nativeDiagnostics=null; }
  }

  function compactPlayer() {
    const player=root.Combat?.deps?.player;
    if (!player) return null;
    const jump=player._freeJump;
    return { x:numeric(player.x), y:numeric(player.y), vx:numeric(player.vx), vy:numeric(player.vy),
      height:numeric(player.heightAboveGround), airborne:scalar(jump?.phase), airborneVx:numeric(jump?.vx),
      airborneVy:numeric(jump?.vy), airborneVz:numeric(jump?.vz), dodging:!!player.dodging,
      attack:scalar(root.Combat?.currentPlayerMeleeThreat?.()?.source) || attackName(player._banditAction?.data),
      actionPhase:scalar(player._banditAction?.phase), lunging:!!player.lunging, lungeRemainingS:numeric(player.lungeT), lungeDistancePx:numeric(player.lungeDistancePx), lungePitch:numeric(player.lungeAimPitch) };
  }

  function noteHitchRender(camera, area, draws, completed, nativeDiagnostics = null, memory = null) {
    if (!hitchTimingFrame || !hitchEnabled) return;
    const p=camera?.position, q=camera?.quaternion;
    hitchTimingFrame.camera={area:scalar(area),x:numeric(p?.x),y:numeric(p?.y),z:numeric(p?.z),
      qx:numeric(q?.x),qy:numeric(q?.y),qz:numeric(q?.z),qw:numeric(q?.w),completed:!!completed};
    hitchTimingFrame.draws=draws ? {calls:numeric(draws.draws),triangles:numeric(draws.triangles),renderCalls:numeric(draws.renderCalls),geometries:numeric(memory?.geometries),textures:numeric(memory?.textures)} : null;
    hitchTimingFrame.nativeDiagnostics=nativeDiagnostics; // Bounded primitive pass rows owned by the completed render frame.
  }

  function appendHitchActivity(label, area, start, end, count, col, row) {
    if (!hitchEnabled || hitchSuspended() || !Number.isFinite(start) || !Number.isFinite(end)) return;
    const event={label:scalar(label),area:scalar(area || root.Combat?.deps?.getCurrentArea?.()),startMs:start,endMs:end,
      durationMs:Math.max(0,end-start),count:numeric(count),col:numeric(col),row:numeric(row)};
    if (event.area !== hitch.area) return;
    hitchActivities.push(event);
    if (hitchActivities.length>HITCH_ACTIVITY_LIMIT) hitchActivities.shift();
    for(const report of lungeRecoveries)if(event.area===report.area&&event.endMs>=report.lunge.committedAtMs){
      const rows=report.timeline.recoveryActivities;
      if(rows.length<HITCH_ACTIVITY_LIMIT)rows.push(event);else report.timeline.omittedRecoveryActivities++;
    }
    if (hitchRecovery && event.area===hitchRecovery.area && event.endMs>=hitchRecovery.intervalEndMs) {
      const events=hitchRecovery.timeline.recoveryActivities;
      if (events.length<HITCH_ACTIVITY_LIMIT) events.push(event);
      else hitchRecovery.timeline.omittedRecoveryActivities++;
    }
  }

  function beginHitchActivity(label,eventTimestamp) {
    if (!hitchEnabled || hitchSuspended()) return null;
    const token={label,start:performance.now(),area:root.Combat?.deps?.getCurrentArea?.()};
    if(hitchMode==='lunge'){
      const edge=/^input: (.+) (press|release|cancel) -> (.+)$/.exec(label);
      if(edge){
        const [,source,phase,action]=edge;
        const eventAt=Number(eventTimestamp); // DOM timestamp shares performance.now() origin in modern browsers.
        const at=Number.isFinite(eventAt)&&eventAt>0&&eventAt<=token.start&&token.start-eventAt<60000?eventAt:token.start;
        const input={source,phase,action,atMs:at,dispatchAtMs:token.start,area:token.area,frameId:hitchTimingFrame?.id??null,before:compactPlayer(),preFrames:[]};
        // Snapshot the ring only on actual physical edges, not on held-input ticks.
        input.preFrames=completedLungeFrames(input.area,input.atMs);
        token.input=input;token.previousInput=lungeInput;lungeInput=input;
        if(phase==='press'&&/^(?:action[123]|attack|tap[12]|hold[12])$/i.test(action)){
          if(lungeHeld.size>=16)lungeHeld.delete(lungeHeld.keys().next().value);
          lungeHeld.set(source,input);
        }else if(phase!=='press'){
          input.press=lungeHeld.get(source)||null;
          lungeHeld.delete(source);
        }
      }
    }
    return token;
  }

  function endHitchActivity(token,count=null) {
    if (!token)return;
    const end=performance.now();
    if(token.input){token.input.endMs=end;lungeInput=token.previousInput||null;}
    appendHitchActivity(token.label,token.area,token.start,end,count);
  }

  function noteHitchActivity(label,area,count=null,col=null,row=null) {
    if (!hitchEnabled || hitchSuspended()) return;
    const now=performance.now();
    appendHitchActivity(label,area,now,now,count,col,row);
  }

  // Major garbage collections are invisible to Long Task / LoAF attribution and
  // to performance.memory (frozen without a browser flag). A promoted canary
  // tells us one completed: an object is held strongly for GC_CANARY_PROMOTE_MS
  // (long enough to survive scavenges into the old generation), then only through
  // a WeakRef; when that WeakRef reads empty at a frame start, a full (major) GC
  // ran since the previous frame. Cost: one tiny object every few seconds.
  const GC_CANARY_PROMOTE_MS = 2000;
  let gcCanaryStrong = null, gcCanaryStrongAt = 0, gcCanaryWeak = null, gcMajorCount = 0;
  function sampleMajorGc(nowMs) {
    if (typeof WeakRef !== 'function') return null;
    let collected = false;
    if (gcCanaryWeak && gcCanaryWeak.deref() === undefined) { collected = true; gcCanaryWeak = null; gcMajorCount++; }
    if (gcCanaryStrong && nowMs - gcCanaryStrongAt >= GC_CANARY_PROMOTE_MS && !gcCanaryWeak) {
      gcCanaryWeak = new WeakRef(gcCanaryStrong); gcCanaryStrong = null;
    }
    if (!gcCanaryStrong && !gcCanaryWeak) { gcCanaryStrong = { canary: true }; gcCanaryStrongAt = nowMs; }
    return collected;
  }

  function startHitchTimings() {
    if (hitchTimingOff) return;
    const observer = {
      beginFrame(timestamp,id) {
        if (hitchTimingOff !== release || !hitchEnabled) return;
        const frame = hitchTimingSlots[hitchTimingSlot=(hitchTimingSlot+1)%hitchTimingSlots.length];
        frame.id=id; frame.startMs=performance.now(); frame.endMs=0; frame.driverMs=null; frame.completed=false; frame.omitted=0;
        frame.subsystems.clear(); frame.subscribers.clear();
        frame.before=frame.after=frame.camera=frame.draws=frame.counters=frame.nativeDiagnostics=null; frame.area=null; frame.preAt=null; frame.rafTimestamp=timestamp; frame.recorderEndSampleMs=null;
        const prior=hitchTimingPrevious; // Carry the full preceding recorder-tail cost into the next serialized row.
        frame.previousRecorderTailMs=prior?.id===id-1&&Number.isFinite(prior.recorderEndAtMs)?Math.max(0,prior.recorderEndAtMs-prior.endMs):null;
        frame.recorderEndAtMs=null;
        frame.majorGcBefore=sampleMajorGc(frame.startMs); // True: a full GC finished between the previous frame and this one.
        hitchTimingFrame=frame;
      },
      subscriber(id,phase,ms) {
        if (hitchTimingFrame && hitchTimingOff === release) addHitchTiming(hitchTimingFrame.subscribers,phase+'/'+id,ms,hitchTimingFrame);
      },
      driver(ms,completed) {
        if (hitchTimingFrame && hitchTimingOff === release) { hitchTimingFrame.driverMs=ms; hitchTimingFrame.completed=completed; }
      },
      endFrame() {
        if (hitchTimingOff !== release || !hitchTimingFrame) return;
        const f=hitchTimingFrame;
        f.endMs=performance.now(); // Exclude recorder's own end-of-frame sampling from scheduler cost.
        // An optional producer must not strand the ring or abort the remaining samples.
        try { f.after=compactPlayer(); } catch (_) {}
        f.counters={farmBatches:null,surface:null,autosave:null};
        try { f.counters.farmBatches=root.FarmTileRenderBatches?.hitchContext?.() || null; } catch (_) {}
        try { f.counters.surface=root.EnvironmentSurfaceMicroPlateau?.hitchContext?.() || null; } catch (_) {}
        try { f.counters.autosave=root.HobunjiAutosaveScheduler?.getStatus?.() || null; } catch (_) {}
        f.recorderEndSampleMs=performance.now()-f.endMs;
        hitchTimingPrevious=f; hitchTimingFrame=null;
        if(lungeRecoveries.length){
          const matching=lungeRecoveries.filter(r=>r.area===f.area&&f.id>=r.timeline.triggerFrameId);
          if(matching.length){
            const row=serializeHitchFrame(f);
            for(const report of matching){
              const rows=report.timeline.recoveryFrames;
              rows.push(row);report.intervalEndMs=Math.max(report.intervalEndMs,f.endMs);
              extendGapEvidence(report,f.endMs);
              if(!f.after?.lunging)report.timeline.framesAfterLunge=(report.timeline.framesAfterLunge||0)+1;
              else report.timeline.framesAfterLunge=0;
              if(report.timeline.framesAfterLunge>=HITCH_POST_FRAMES||rows.length>=LUNGE_MAX_FRAMES){
                report.timeline.recoveryEnded=rows.length>=LUNGE_MAX_FRAMES?'frame limit':'complete';
                lungeRecoveries.splice(lungeRecoveries.indexOf(report),1);
              }
            }
          }
        }
        if (hitchRecovery && f.area===hitchRecovery.area && f.id>=hitchRecovery.timeline.triggerFrameId) {
          const rows=hitchRecovery.timeline.recoveryFrames;
          if (rows.length<HITCH_POST_FRAMES) { rows.push(serializeHitchFrame(f)); extendGapEvidence(hitchRecovery,f.endMs); }
          if (rows.length===HITCH_POST_FRAMES) { hitchRecovery.timeline.recoveryEnded='complete'; hitchRecovery=null; }
        }
        f.recorderEndAtMs=performance.now(); // Includes recovery-row serialization, not just state sampling.
      }
    };
    const release = root.RuntimeFrameScheduler?.registerTimingObserver?.(observer);
    if (typeof release === 'function') hitchTimingOff=release;
  }

  function previousHitchTiming(frameId) {
    const f=hitchTimingPrevious;
    if (!f || !Number.isInteger(frameId) || f.id!==frameId-1) return null;
    return serializeHitchFrame(f);
  }

  function serializeHitchFrame(f) {
    const sorted = map => Array.from(map,([name,ms])=>({name,ms:Math.round(ms*1000)/1000})).sort((a,b)=>b.ms-a.ms);
    return { frameId:f.id, schedulerStartMs:f.startMs, schedulerEndMs:f.endMs,
      schedulerMs:f.endMs-f.startMs, driverMs:f.driverMs, driverCompleted:f.completed, omittedLabels:f.omitted,
      preGameAtMs:f.preAt, rafTimestamp:f.rafTimestamp, area:f.area, before:f.before, after:f.after, camera:f.camera, draws:f.draws, nativeRender:f.nativeDiagnostics, counters:f.counters,
      recorderEndSampleMs:numeric(f.recorderEndSampleMs), previousRecorderTailMs:numeric(f.previousRecorderTailMs), subsystems:sorted(f.subsystems), subscribers:sorted(f.subscribers),
      majorGcBefore:f.majorGcBefore ?? null, majorGcTotal:gcMajorCount, // Canary: a full GC finished during the previous frame or the gap before this one (WeakRefs clear only between tasks). Null where WeakRef is unavailable. A slow previous frame or gap next to true is likely GC, not GPU or script.

      note:'Previous full scheduler frame, not exact pre-to-pre interval. Inclusive CPU wall times overlap: pre-render subscribers and nested subsystem timings are part of driver time. Never sum these rows; GPU execution and browser gaps are not measured here.' };
  }

  function resetHitchBaseline() {
    hitch.area = null; hitch.last = null; hitch.mean = 0; hitch.warm = 0;
    hitch.lastCapture = -Infinity; hitch.skip = 0; hitch.samples = 0; hitch.armed = true;
    hitch.x = null; hitch.y = null; hitchEvents.length = 0;
    hitchPreAt = null; hitchPreviousStart = null; hitchPreviousMs = null; hitchObserverMs = 0;
    clearHitchTimeline('baseline reset'); hitchActivities.length=0;
    hitchBrowserRecent.length = 0; hitchBrowserFloor = Infinity; hitchBrowserEvictedThrough = -Infinity;
    gapBrowserRecent.length=0;gapBrowserEvictedThrough=-Infinity;
    resetCallbackEvidence();
  }

  function updateLagSnapshotStatusUI() {
    const el = document.getElementById('lagSnapshotStatus');
    if (!el) return;
    const last = hitchHistory[hitchHistory.length - 1];
    el.textContent = !hitchEnabled ? 'Recorder off · manual cache snapshots still available.'
      : hitchMode==='lunge' ? 'Lunge recorder armed · '+hitchHistory.filter(r=>r.kind==='player-lunge').length+' retained · '+lungeRecoveries.length+' recording · '+lungeDropped+' dropped pending.'
      : last ? 'Last hitch: ' + last.triggerFps.toFixed(1) + ' FPS (baseline ' + last.baselineFps.toFixed(1) + ') · ' + last.area + ' · ' + hitchHistory.length + ' retained · browser attribution: ' + HITCH_BROWSER_TYPES.filter(type => hitchBrowserSupported[type]).length + '/2 APIs.'
      : hitch.warm >= HITCH_WARMUP_MS && hitch.samples >= 20 ? 'Armed · waiting for an exceptional drop.' : 'Learning local frame-time baseline; waiting for an exceptional drop.';
  }

  function numeric(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
  function scalar(value) { return typeof value === 'string' ? value.slice(0, 120) : numeric(value); }
  function hitchSource(value) {
    const clean = String(value || '').split(/[?#]/)[0];
    return (clean.includes('/docs/') ? clean.slice(clean.lastIndexOf('/docs/') + 6) : clean.split('/').pop() || 'unattributed').slice(0, 160);
  }

  function hitchBrowserDetail(type, entry, start, duration) {
    const detail = { type, startMs: start, durationMs: duration };
    if (type === 'longtask') {
      detail.name = scalar(entry.name);
      detail.attribution = Array.from(entry.attribution || []).slice(0, 3)
        .map(a => ({ name: scalar(a.name), containerType: scalar(a.containerType) }));
    } else {
      const end = start + duration, render = numeric(entry.renderStart), layout = numeric(entry.styleAndLayoutStart);
      detail.blockingMs = numeric(entry.blockingDuration);
      detail.preRenderMs = render > 0 && render >= start && render <= end ? render - start : null;
      detail.renderPhaseMs = detail.preRenderMs === null ? null : duration - detail.preRenderMs;
      detail.styleToEndMs = layout > 0 && layout >= start && layout <= end ? end - layout : null;
      let scriptMs = 0;
      const top = [], gapScripts=[]; // Preserve trigger's top five and up to 48 script spans for gap attribution.
      let omittedGapScripts=0;
      for (const script of entry.scripts || []) {
        const ms = Math.max(0, numeric(script.duration) || 0);
        scriptMs += ms;
        const row={ source: hitchSource(script.sourceURL), functionName: scalar(script.sourceFunctionName),
          invokerType: scalar(script.invokerType), durationMs: ms, forcedLayoutMs: numeric(script.forcedStyleAndLayoutDuration),
          startMs: numeric(script.startTime), sourceCharPosition: numeric(script.sourceCharPosition) };
        if(gapScripts.length<48)gapScripts.push(row);else omittedGapScripts++;
        if (top.length >= 5 && ms <= top[top.length - 1].durationMs) continue;
        top.push(row);
        top.sort((a, b) => b.durationMs - a.durationMs);
        if (top.length > 5) top.pop();
      }
      detail.scriptMs = scriptMs;
      detail.unattributedMs = Math.max(0, duration - scriptMs);
      detail.scripts = top;
      detail.gapScripts=gapScripts;detail.omittedGapScripts=omittedGapScripts;
    }
    return detail;
  }

  function hitchBrowserOverlap(report, start, duration) {
    return Math.max(0, Math.min(report.intervalEndMs, start + duration) - Math.max(report.intervalStartMs, start));
  }

  function attachHitchBrowser(report, detail) {
    const overlapMs = hitchBrowserOverlap(report, detail.startMs, detail.durationMs);
    if (!overlapMs || !report.browser) return;
    const bucket = report.browser[detail.type]; // Long tasks and LoAFs can overlap; do not add their totals together.
    bucket.count++;
    if (bucket.entries.length >= HITCH_BROWSER_REPORT_LIMIT &&
        overlapMs <= bucket.entries[bucket.entries.length - 1].overlapMs) return;
    const {gapScripts,omittedGapScripts,...summary}=detail; // Keep legacy trigger export compact; full evidence is exported once below.
    bucket.entries.push({ ...summary, overlapMs });
    bucket.entries.sort((a,b) => b.overlapMs - a.overlapMs);
    if (bucket.entries.length > HITCH_BROWSER_REPORT_LIMIT) bucket.entries.pop();
  }

  function timelineFrames(report) {
    const frames=new Map(); // Deduplicate overlapping input/pre/recovery snapshots by scheduler frame ID.
    for(const row of [...(report.timeline?.inputPreFrames||[]),...(report.timeline?.preFrames||[]),...(report.timeline?.recoveryFrames||[])])
      if(Number.isInteger(row.frameId)&&Number.isFinite(row.schedulerStartMs)&&Number.isFinite(row.schedulerEndMs))frames.set(row.frameId,row);
    return [...frames.values()].sort((a,b)=>a.frameId-b.frameId);
  }
  function attachGapEvidence(report,detail,now) {
    const evidence=gapEvidenceByReport.get(report);
    if(!evidence||!report.browser?.[detail.type]?.supported)return;
    const end=report.timeline.recoveryEnded==='pending'?Math.max(evidence.end,now):evidence.end;
    if(detail.startMs>=end||detail.startMs+detail.durationMs<=evidence.start)return;
    if(evidence.entries.length>=HITCH_GAP_EVIDENCE_LIMIT){evidence.truncated=true;return;}
    evidence.entries.push(detail); // Same compact object may serve overlapping lunge reports.
  }
  function beginGapEvidence(report,now) {
    const frames=timelineFrames(report),start=frames[0]?.schedulerStartMs??report.intervalStartMs;
    const evidence={start,end:Math.max(now,frames.at(-1)?.schedulerEndMs??now),entries:[],truncated:gapBrowserEvictedThrough>start,callbacks:[],callbackTruncated:callbackEvictedThrough>start};
    gapEvidenceByReport.set(report,evidence);
    for(const span of callbackRecent)attachCallbackSpan(report,span);
    for(const item of gapBrowserRecent){
      if(item.startMs>=evidence.end||item.startMs+item.durationMs<=start||!report.browser?.[item.type]?.supported)continue;
      item.detail ||= hitchBrowserDetail(item.type,item.entry,item.startMs,item.durationMs);
      attachGapEvidence(report,item.detail,now);
    }
  }
  function extendGapEvidence(report,end) {
    const evidence=gapEvidenceByReport.get(report);if(evidence)evidence.end=Math.max(evidence.end,end);
  }
  function clippedInterval(start,end,lo,hi) {
    if(!Number.isFinite(start)||!Number.isFinite(end))return null;
    const a=Math.max(start,lo),b=Math.min(end,hi);
    return b>a?[a,b]:null;
  }
  function unionIntervalMs(intervals) {
    const ordered=intervals.filter(Boolean).sort((a,b)=>a[0]-b[0]); // Export only; no per-frame sorting.
    let total=0,start=null,end=null;
    for(const [a,b] of ordered){
      if(start===null){start=a;end=b;}
      else if(a<=end)end=Math.max(end,b);
      else{total+=end-start;start=a;end=b;}
    }
    return start===null?0:total+end-start;
  }
  function summarizeFrameGaps(report) {
    const evidence=gapEvidenceByReport.get(report),frames=timelineFrames(report),gaps=[];
    const entries=evidence?.entries||[],callbacks=evidence?.callbacks||[],activities=[...(report.timeline?.activities||[]),...(report.timeline?.recoveryActivities||[])];
    for(let i=1;i<frames.length;i++){
      const previous=frames[i-1],next=frames[i];
      if(next.frameId!==previous.frameId+1||previous.area!==next.area||!previous.driverCompleted||!next.driverCompleted)continue;
      const lo=previous.schedulerEndMs,hi=next.schedulerStartMs;
      if(hi<lo)continue;
      const tasks=[],loafs=[],scripts=[],namedScripts=[],layout=[],render=[],producers=[],callbackSpans=[],namedCallbacks=[],bySource=new Map(),byProducer=new Map(),byCallback=new Map();
      const clip=(a,b)=>clippedInterval(a,b,lo,hi);
      for(const entry of entries){
        const end=entry.startMs+entry.durationMs,span=clip(entry.startMs,end);
        if(!span)continue;
        if(entry.type==='longtask'){tasks.push(span);continue;}
        loafs.push(span);
        if(Number.isFinite(entry.styleToEndMs))layout.push(clip(end-entry.styleToEndMs,end));
        if(Number.isFinite(entry.renderPhaseMs))render.push(clip(end-entry.renderPhaseMs,end));
        for(const script of entry.gapScripts||entry.scripts||[]){
          if(!Number.isFinite(script.startMs))continue;
          const part=clip(script.startMs,script.startMs+script.durationMs);
          if(!part)continue;
          scripts.push(part);
          if(script.source&&script.source!=='unattributed')namedScripts.push(part); // An unknown URL is measured work, not identified source attribution.
          const label=[script.source,script.functionName].filter(Boolean).join(' / ');
          if(!bySource.has(label))bySource.set(label,[]);
          bySource.get(label).push(part);
        }
      }
      for(const event of activities){
        const part=clip(event.startMs,event.endMs);if(part){producers.push(part);if(!byProducer.has(event.label))byProducer.set(event.label,[]);byProducer.get(event.label).push(part);}
      }
      for(const event of callbacks){
        const part=clip(event.startMs,event.endMs);if(!part)continue;
        callbackSpans.push(part);
        if(!event.label.includes('unattributed closure')&&!event.label.includes('unknown call site')&&!event.label.includes(': function '))namedCallbacks.push(part);
        if(!byCallback.has(event.label))byCallback.set(event.label,[]);byCallback.get(event.label).push(part);
      }
      const recorder=Number.isFinite(next.previousRecorderTailMs)?clip(lo,lo+next.previousRecorderTailMs):null;
      const browserEnvelopeMs=unionIntervalMs([...tasks,...loafs]);
      const measuredEnvelopeMs=unionIntervalMs([...tasks,...loafs,...producers,...callbackSpans,recorder]);
      const taskOrScriptMs=unionIntervalMs([...tasks,...scripts,...producers,recorder]); // LoAF coverage alone does not identify work.
      const identifiedMs=unionIntervalMs([...namedScripts,...producers,...namedCallbacks,recorder]); // Unknown long-task envelopes alone are not named work.
      const allMeasuredMs=unionIntervalMs([...tasks,...scripts,...producers,...callbackSpans,recorder]);
      gaps.push({previousFrameId:previous.frameId,nextFrameId:next.frameId,startMs:lo,endMs:hi,gapMs:hi-lo,
        recorderTailMs:recorder?recorder[1]-recorder[0]:Number.isFinite(next.previousRecorderTailMs)?0:null,
        longTaskOverlapMs:report.browser?.longtask?.supported?unionIntervalMs(tasks):null,
        longAnimationFrameOverlapMs:report.browser?.['long-animation-frame']?.supported?unionIntervalMs(loafs):null,
        scriptOverlapMs:report.browser?.['long-animation-frame']?.supported?unionIntervalMs(scripts):null,
        namedScriptOverlapMs:report.browser?.['long-animation-frame']?.supported?unionIntervalMs(namedScripts):null,
        renderPhaseOverlapMs:report.browser?.['long-animation-frame']?.supported?unionIntervalMs(render):null,
        styleToEndOverlapMs:report.browser?.['long-animation-frame']?.supported?unionIntervalMs(layout):null,
        producerActivityOverlapMs:unionIntervalMs(producers),
        callbackOverlapMs:unionIntervalMs(callbackSpans),namedCallbackOverlapMs:unionIntervalMs(namedCallbacks),
        identifiedWorkOverlapMs:identifiedMs,notCoveredByIdentifiedWorkMs:Math.max(0,hi-lo-identifiedMs),
        notCoveredByMeasuredTaskScriptProducerOrCallbackMs:Math.max(0,hi-lo-allMeasuredMs),
        callbackSources:[...byCallback].map(([source,spans])=>({source,overlapMs:unionIntervalMs(spans)})).sort((a,b)=>b.overlapMs-a.overlapMs).slice(0,8),
        browserEnvelopeMs,uncoveredByReportedIntervalsMs:Math.max(0,hi-lo-measuredEnvelopeMs),
        taskScriptOrProducerOverlapMs:taskOrScriptMs,notCoveredByTaskScriptOrProducerMs:Math.max(0,hi-lo-taskOrScriptMs),
        nextRafCallbackDelayMs:Number.isFinite(next.rafTimestamp)?hi-next.rafTimestamp:null,
        rafTimestampDeltaMs:Number.isFinite(next.rafTimestamp)&&Number.isFinite(previous.rafTimestamp)?next.rafTimestamp-previous.rafTimestamp:null,
        producerSources:[...byProducer].map(([source,spans])=>({source,overlapMs:unionIntervalMs(spans)})).sort((a,b)=>b.overlapMs-a.overlapMs).slice(0,8),
        scriptSources:[...bySource].map(([source,spans])=>({source,overlapMs:unionIntervalMs(spans)})).sort((a,b)=>b.overlapMs-a.overlapMs).slice(0,5)});
    }
    return {gaps,evidenceEntries:entries.length,evidenceMayBeTruncated:!!evidence?.truncated,
      omittedBrowserScripts:entries.reduce((sum,e)=>sum+(e.omittedGapScripts||0),0),
      callbackAttribution:{enabled:report.captureBuild?.callbackAttribution===true,minimumMs:CALLBACK_MIN_MS,stackBudgetPerSecond:CALLBACK_STACKS_PER_SECOND,entries:callbacks,mayBeTruncated:!!evidence?.callbackTruncated},
       evidence:entries, // Raw bounded spans permit independent reanalysis of gaps and cross-report deduplication.
      note:'Adjacent completed same-area frames only. Overlapping columns are not additive. LoAF envelopes/render phases are not identified work or GPU time. Compare notCoveredByIdentifiedWorkMs for source attribution; anonymous browser scripts and task envelopes can be measured without identifying their producer. RAF timestamp differences describe browser callback timing, not GPU latency. Callback spans are inclusive synchronous wall time, not additive. Timers scheduled before arming, early registered callbacks, promises, events and sub-2ms callbacks are incompletely observed. Short tasks, GC, pacing, GPU/OS and missing entries remain possible.'};
  }
  function exportHitchHistory() {
    drainHitchBrowser();
    return JSON.parse(JSON.stringify(hitchHistory.map(report=>({...report,timeline:{...report.timeline,frameGaps:summarizeFrameGaps(report)}}))));
  }

  // Short plain-text digest of an exported history (default: the live one).
  // The full export is often megabytes (every report carries up to 90 frame
  // rows plus raw browser evidence); this answers "where did the time go" in
  // a few KB that fit in a chat message or bug report. Pure: it reads only the
  // exported JSON shape, so an old saved export can be summarized from the
  // console with GameplayHitchRecorder.summary(JSON.parse(text)).
  function summarizeHitchHistory(history) {
    const reports=Array.isArray(history)?history:exportHitchHistory();
    if(!reports.length)return 'No hitch or lunge reports recorded yet.';
    const ms=v=>Number.isFinite(v)?(Math.abs(v)>=10?Math.round(v):Math.round(v*10)/10)+'ms':'?';
    const pct=(a,b)=>b>0?Math.round(100*a/b)+'%':'?';
    const quant=(values,q)=>{const s=values.filter(Number.isFinite).sort((a,b)=>a-b);return s.length?s[Math.min(s.length-1,Math.floor(q*(s.length-1)+0.5))]:NaN;};
    const frames=new Map(),gaps=new Map(); // Overlapping reports share frames; count each once.
    for(const report of reports){
      for(const f of timelineFrames(report))frames.set(f.area+':'+f.frameId,f);
      for(const g of report.timeline?.frameGaps?.gaps||[])gaps.set(report.area+':'+g.nextFrameId,{...g,area:report.area});
    }
    const frameList=[...frames.values()],gapList=[...gaps.values()];
    const lunges=reports.filter(r=>r.kind==='player-lunge');
    const build=reports.at(-1).captureBuild||{};
    const areas=[...new Set(reports.map(r=>r.area).filter(Boolean))];
    const lines=[];
    lines.push('== Hobunji hitch/lunge summary ==');
    lines.push(reports.length+' reports ('+lunges.length+' lunges, '+(reports.length-lunges.length)+' relative hitches) · area '+(areas.join(', ')||'?')+
      ' · commit '+(build.commit?build.commit.slice(0,10):'not in URL')+' · '+(build.renderer||'?')+(build.backend?'/'+build.backend:'')+
      ' · pixelRatio '+(build.pixelRatio??'?')+' · fullResidency '+build.fullResidency+' · profiler '+(build.profilerEnabled?'ON (adds cost)':'off'));
    const sched=frameList.map(f=>f.schedulerMs),gapMs=gapList.map(g=>g.gapMs);
    const baseline=quant(reports.map(r=>r.baselineFrameMs),0.5);
    const gcFrames=frameList.filter(f=>f.majorGcBefore===true);
    lines.push('');
    lines.push('Frames: '+frameList.length+' unique · game work (scheduler) median '+ms(quant(sched,0.5))+', p95 '+ms(quant(sched,0.95))+', max '+ms(Math.max(...sched.filter(Number.isFinite)))+
      ' · baseline frame '+ms(baseline)+(Number.isFinite(baseline)?' (~'+Math.round(1000/baseline)+' fps)':''));
    const gapTotal=gapMs.reduce((a,b)=>a+(b||0),0);
    const schedAdj=gapList.reduce((a,g)=>a+(frames.get(g.area+':'+g.nextFrameId)?.schedulerMs||0),0); // Game work of the frame each gap leads into.
    if(gapList.length){
      const identified=gapList.reduce((a,g)=>a+(g.identifiedWorkOverlapMs||0),0);
      lines.push('Between frames (browser render/GPU/GC/other tasks): '+gapList.length+' gaps, median '+ms(quant(gapMs,0.5))+', max '+ms(Math.max(...gapMs))+
        ' · '+pct(gapTotal,gapTotal+schedAdj)+' of measured wall time is BETWEEN frames, '+pct(schedAdj,gapTotal+schedAdj)+' inside game scripts'+
        ' · only '+pct(identified,gapTotal)+' of gap time is attributed to a named source');
    }
    lines.push('Major GCs detected: '+gcFrames.length+' of '+frameList.length+' frames had a full GC just before them'+(gcFrames.length?' (frames '+gcFrames.slice(0,8).map(f=>f.frameId).join(', ')+')':''));

    const tally=(rows,key)=>{const m=new Map();for(const f of frameList)for(const row of f[key]||[]){const e=m.get(row.name)||{total:0,max:0,n:0};e.total+=row.ms;e.max=Math.max(e.max,row.ms);e.n++;m.set(row.name,e);}
      return [...m].sort((a,b)=>b[1].total-a[1].total);};
    const fmtTally=(rows,n)=>rows.slice(0,n).map(([name,e])=>'  '+name+': avg '+ms(e.total/frameList.length)+'/frame, worst '+ms(e.max)).join('\n');
    const subs=tally(frameList,'subsystems'),subscribers=tally(frameList,'subscribers');
    if(subs.length){lines.push('');lines.push('Top game subsystems (inclusive — nested rows overlap, do not add up):');lines.push(fmtTally(subs,8));}
    if(subscribers.length){lines.push('Top frame subscribers:');lines.push(fmtTally(subscribers,6));}

    const gapSources=new Map();
    for(const g of gapList)for(const [kind,list] of [['producer',g.producerSources],['callback',g.callbackSources],['script',g.scriptSources]])
      for(const s of list||[]){const k=kind+': '+s.source,e=gapSources.get(k)||{total:0,max:0};e.total+=s.overlapMs||0;e.max=Math.max(e.max,s.overlapMs||0);gapSources.set(k,e);}
    const gapTop=[...gapSources].filter(([,e])=>e.total>=1).sort((a,b)=>b[1].total-a[1].total).slice(0,6);
    if(gapTop.length){lines.push('');lines.push('Named work found between frames:');lines.push(gapTop.map(([k,e])=>'  '+k+': total '+ms(e.total)+', worst '+ms(e.max)).join('\n'));}

    const gapBefore=f=>gaps.get(f.area+':'+f.frameId)?.gapMs??0;
    const slow=frameList.map(f=>({f,total:(f.schedulerMs||0)+gapBefore(f)})).sort((a,b)=>b.total-a.total).slice(0,6);
    lines.push('');
    lines.push('Slowest frames (gap before + game work):');
    for(const {f,total} of slow){
      const top=(f.subsystems||[]).slice(0,3).map(s=>s.name+' '+ms(s.ms)).join(', ');
      lines.push('  #'+f.frameId+' '+ms(total)+' = gap '+ms(gapBefore(f))+' + game '+ms(f.schedulerMs)+(f.majorGcBefore?' · MAJOR GC':'')+(f.after?.lunging?' · lunging':'')+
        (f.draws?' · '+(f.draws.calls??'?')+' draws':'')+(top?' · '+top:''));
    }

    if(lunges.length){
      lines.push('');
      lines.push('Per lunge:');
      for(const r of lunges.slice(-12)){
        const own=timelineFrames(r),worst=own.reduce((w,f)=>(f.schedulerMs||0)+gapBefore(f)>((w?.schedulerMs||0)+(w?gapBefore(w):0))?f:w,null);
        lines.push('  lunge '+(r.lunge?.sequence??'?')+': input→commit '+ms(r.lunge?.inputToCommitMs)+' · '+own.length+' frames · worst '+(worst?'#'+worst.frameId+' '+ms((worst.schedulerMs||0)+gapBefore(worst)):'?')+
          ' · GC frames '+own.filter(f=>f.majorGcBefore===true).length+' · '+(r.timeline?.recoveryEnded||'?'));
      }
      if(lunges.length>12)lines.push('  ('+(lunges.length-12)+' older lunges omitted)');
    }

    lines.push('');
    const verdict=[];
    if(gapList.length&&gapTotal>schedAdj)verdict.push('Most frame time is spent OUTSIDE game scripts (between frames). Look at rendering/GPU cost, garbage collection and browser work before optimizing gameplay code.');
    else if(subs.length)verdict.push('Most frame time is inside game scripts; biggest inclusive subsystem: '+subs[0][0]+'.');
    const slowGc=slow.filter(s=>s.f.majorGcBefore).length;
    if(slowGc)verdict.push(slowGc+' of the '+slow.length+' slowest frames follow a major GC — allocation pressure, not a single slow system.');
    if(build.profilerEnabled)verdict.push('The live profiler was on during capture; it inflates timings. Record again with it off for cleaner numbers.');
    lines.push('Reading: '+(verdict.join(' ')||'not enough data.'));
    return lines.join('\n');
  }

  function ingestHitchBrowser(type, entries) {
    if (!hitchEnabled) return;
    for (const entry of entries || []) {
      try {
        const start = numeric(entry.startTime), duration = numeric(entry.duration);
        if (start === null || duration === null || duration <= 0 || start + duration > performance.now()) continue;
        // Browser delivery can occur after the next pre-game callback. Match timestamps,
        // not callback arrival or current actor state. Existing reports remain enrichable.
        // No array allocation, URL parsing or script walking for ordinary slow frames.
        let detail = null; // Decode once only if an existing report overlaps.
        for (const report of hitchHistory) {
          if (!report.browser?.[type]?.supported || !hitchBrowserOverlap(report, start, duration)) continue;
          detail ||= hitchBrowserDetail(type, entry, start, duration);
          attachHitchBrowser(report, detail);
        }
        // SW-02 retains a separate bounded timeline window so recovery and pre-input gaps can be matched at export.
        const now=performance.now();
        for(const report of hitchHistory){
          const evidence=gapEvidenceByReport.get(report);
          const end=report.timeline?.recoveryEnded==='pending'?now:evidence?.end;
          if(!evidence||!report.browser?.[type]?.supported||start>=end||start+duration<=evidence.start)continue;
          detail ||= hitchBrowserDetail(type,entry,start,duration);
          attachGapEvidence(report,detail,now);
        }
        const item={type,entry,startMs:start,durationMs:duration,detail}; // Shared lazy decoding across trigger and timeline buffers.
        if(start+duration>hitchBrowserFloor&&!hitchSuspended()){
          gapBrowserRecent.push(item);
          if(gapBrowserRecent.length>HITCH_GAP_EVIDENCE_LIMIT){const removed=gapBrowserRecent.shift();gapBrowserEvictedThrough=Math.max(gapBrowserEvictedThrough,removed.startMs+removed.durationMs);}
        }
        // Older, late entries can only enrich existing reports, never a future interval.
        if (start + duration > Math.max(hitchBrowserFloor, hitch.last ?? Infinity) && !hitchSuspended()) {
          hitchBrowserRecent.push(item);
          if (hitchBrowserRecent.length > HITCH_BROWSER_LIMIT) {
            const removed = hitchBrowserRecent.shift();
            hitchBrowserEvictedThrough = Math.max(hitchBrowserEvictedThrough, removed.startMs + removed.durationMs);
          }
        }
      } catch (_) { /* Optional attribution must not interfere with gameplay. */ }
    }
  }

  function startHitchBrowser() {
    if (hitchBrowserStarted) return;
    hitchBrowserStarted = true;
    hitchBrowserSupported = {};
    const Observer = root.PerformanceObserver;
    for (const type of HITCH_BROWSER_TYPES) {
      hitchBrowserSupported[type] = false;
      if (typeof Observer !== 'function' ||
          (Array.isArray(Observer.supportedEntryTypes) && !Observer.supportedEntryTypes.includes(type))) continue;
      let observer;
      try {
        observer = new Observer(list => {
          if (hitchBrowserObservers.get(type) !== observer) return;
          const began = performance.now(); // Measure observer overhead separately from game work.
          try { ingestHitchBrowser(type, list.getEntries()); }
          finally {
            const ended=performance.now(); // Preserve observer self-cost rather than attributing it to game code.
            hitchObserverMs+=Math.max(0,ended-began);
            if(ended-began>=2)appendHitchActivity('recorder: browser observer',null,began,ended,null,null,null);
          }
        });
        observer.observe({ type, buffered: false });
        hitchBrowserObservers.set(type, observer);
        hitchBrowserSupported[type] = true;
      } catch (_) { try { observer?.disconnect(); } catch (_) {} }
    }
  }

  function drainHitchBrowser() {
    for (const [type, observer] of hitchBrowserObservers) {
      try { ingestHitchBrowser(type, observer.takeRecords?.()); } catch (_) {}
    }
  }

  function stopHitchBrowser() {
    for (const observer of hitchBrowserObservers.values()) {
      try { observer.disconnect(); } catch (_) {}
    }
    hitchBrowserObservers.clear();
    hitchBrowserStarted = false;
  }

  function hitchBrowserReport(start) {
    const result = {
      recentBufferMayHaveEvictedMatches: hitchBrowserEvictedThrough > start,
      note: 'Browser entries are matched by interval overlap, not proven causes. Counts are observed matches; only the eight largest overlaps per API are retained. Entries can arrive after capture; export drains available records. No entry does not rule out shorter tasks, GC, browser work or GPU waiting.',
    };
    for (const type of HITCH_BROWSER_TYPES) result[type] = { supported: !!hitchBrowserSupported[type], count: 0, entries: [] };
    return result;
  }

  function finishHitchWork() {
    if (!hitchEnabled || hitchPreAt === null || hitchSuspended()) return;
    hitchPreviousStart = hitchPreAt;
    hitchPreviousMs = Math.max(0, performance.now() - hitchPreAt);
    hitchPreAt = null;
  }

  function hitchActivityContext(area, intervalStart, intervalEnd) {
    // Only on a captured outlier. Read existing diagnostics, never cache/storage audits.
    const context = { ranged: null, autosave: null, chunks: null, seasonalSurface: null, precipitation: null, pixelWork:null,distanceCull:null,banditCamps:null,pngOccluders:null };
    try {
      context.ranged = root.RangedWeapons?.hitchContext?.(area) || null; // Read-only bounded flight summary; never normalize ammo loadouts.
    } catch (_) {}
    try {
      const save = root.HobunjiAutosaveScheduler?.getStatus?.();
      if (save) context.autosave = Object.fromEntries(Object.entries(save).filter(([,v]) => Number.isFinite(v)));
    } catch (_) {}
    try {
      const chunk = root.WildernessChunks?.hitchContext?.(area) || root.WildernessChunks?.snapshot?.()?.zones?.find(z => z.mapId === area);
      if (chunk) context.chunks = { loaded: numeric(chunk.loaded), queued: numeric(chunk.queued),
        builds: numeric(chunk.builds), rebuilds: numeric(chunk.rebuilds), lastBuildMs: numeric(chunk.lastBuildMs),
        pendingRetirements:numeric(chunk.pendingRetirements),maxStageMs:numeric(chunk.maxStageMs),lastStage:chunk.lastStage||null,lastRetire:chunk.lastRetire||null,lastIntegration:chunk.lastIntegration||null,
        staged: chunk.stagedBuild ? { key: scalar(chunk.stagedBuild.key), steps: numeric(chunk.stagedBuild.steps),
          workMs: numeric(chunk.stagedBuild.workMs) } : null };
    } catch (_) {}
    try {
      const surface = root.EnvironmentSurfaceMicroPlateau?.hitchContext?.();
      if (surface) {
        // Last-known operation intervals, not additive browser CPU attribution.
        const overlap = (kind) => surface[kind+'Area'] === area &&
          Number.isFinite(surface[kind+'StartMs']) && Number.isFinite(surface[kind+'EndMs'])
          ? Math.max(0,Math.min(intervalEnd,surface[kind+'EndMs'])-Math.max(intervalStart,surface[kind+'StartMs'])) : 0;
        context.seasonalSurface = { ...surface, depthOverlapMs: overlap('depth'),
          buildOverlapMs: overlap('build'), grassOverlapMs: overlap('grass') };
      }
    } catch (_) {}
    try {
      context.precipitation = root.RainPlanes?.hitchContext?.() || null;
    } catch (_) {}
    try { context.distanceCull=root.WildernessDistanceCull?.snapshot?.()||null; } catch (_) {}
    try { context.pngOccluders=root.PngPlaneOutlineOccluder?.snapshot?.()||null; } catch (_) {}
    try { context.banditCamps=nearestHitchCamps(area,root.Combat?.deps?.player); } catch (_) {}
    try { context.pixelWork=root.PixelWorkYield?.hitchContext?.() || null; } catch (_) {} // Snapshot only on captured outliers; no per-frame pixel census.
    try {
      const march = root.HarlyaoNightMarch; // Capture-only census, never a per-frame scene traversal.
      if(march) {
        const suppressed = march.suppressesExterior?.(area) === true;
        context.harlyaoMarch = {suppressed, ...(suppressed ? march.visualComplexitySnapshot?.() : null)};
      }
    } catch (_) {}
    try { context.animalAppearance=root.CreatureGeneticsRender?.memorySnapshot?.() || null; } catch (_) {} // Queue/service latency of first-pet art is included in mobile hitch exports.
    return context;
  }

  // Only capture on an outlier: use the live bandit camp registry and retain the eight nearest centers.
  function nearestHitchCamps(area, player) {
    const camps = root.BanditCamps?.campInstances?.get?.(area);
    if (!camps || !Number.isFinite(player?.x) || !Number.isFinite(player?.y)) return null;
    const rows = []; // Sorted bounded nearest list; no geometry or actor traversal.
    let count = 0;
    for (const camp of camps) {
      if (!Number.isFinite(camp?.homeX) || !Number.isFinite(camp?.homeY)) continue;
      count++;
      const distancePx = Math.hypot(camp.homeX-player.x,camp.homeY-player.y);
      if (rows.length === 8 && distancePx >= rows[7].distancePx) continue;
      rows.push({id:scalar(camp.instance?.id),distancePx,x:camp.homeX,y:camp.homeY,tier:numeric(camp.tier),gangCount:numeric(camp.gangIds?.size),propCount:numeric(camp.props?.length),reinforcementPending:!!camp.reinforcementPending,reinforcementSpawnInFlight:!!camp.reinforcementSpawnInFlight,initialGuardSpawnInFlight:!!camp.initialGuardSpawnInFlight,captainSpawnInFlight:!!camp.captainSpawnInFlight});
      rows.sort((a,b)=>a.distancePx-b.distancePx);
      if(rows.length>8)rows.pop();
    }
    return {count,nearest:rows,note:'Camp-center distances at capture time; correlation only.'};
  }

  function attackName(data) { // Prefer authored name; fall back only to verified primitive identifiers.
    return scalar(data?.meleeThreat?.source || data?.abilityId || data?.comboId || data?.wyrmWitch || data?.lichCast);
  }
  function actorContext(c, player) {
    const action = c._banditAction, animal = c._animalAttack; // Read live action owners, not ability loadouts.
    return {
      id: scalar(c.id), name: scalar(c.name), species: scalar(c.creatureKey || c.rosterRecord?.appearance?.speciesId),
      state: scalar(c.state), telegraph: scalar(c.telegraphState), health: numeric(c.health),
      banditCampId:scalar(c.banditCampInstanceId), banditCampRank:scalar(c.banditCampRank), tribeHunter:!!(c.isTribeHunter || c.isPorakanekiHunter),
      x: numeric(c.x), y: numeric(c.y), vx: numeric(c.vx), vy: numeric(c.vy),
      speed: Number.isFinite(c.vx) && Number.isFinite(c.vy) ? Math.hypot(c.vx, c.vy) : null,
      distancePx: Number.isFinite(c.x) && Number.isFinite(c.y) ? Math.hypot(c.x - player.x, c.y - player.y) : null,
      attack: scalar(animal?.id) || attackName(action?.data) || (c._telegraph ? 'basic telegraph' : null),
      actionPhase: scalar(animal?.approach ? 'approach' : animal?.state?.phase || c.telegraphState || action?.phase),
      heightAboveGround: numeric(c.heightAboveGround), airbornePhase: scalar(c._freeJump?.phase),
      airborneVelocity: c._freeJump ? { x: numeric(c._freeJump.vx), y: numeric(c._freeJump.vy), z: numeric(c._freeJump.vz) } : null,
      dodging: !!c.dodging, visible: typeof c.avatarRef?.group?.visible === 'boolean' ? c.avatarRef.group.visible : null,
    };
  }

  function hitchSuspended() { // Keep opt-in diagnostic work out of other benchmark captures and paused menus.
    return document.hidden || (hitchMode==='lunge'&&root.LoadingScreenRuntime?.coversWorld?.()) || hitchMenu?.classList?.contains('open') || root.ProbePerformanceCapture?.active ||
      root.RenderABBenchmark?.isRunning?.() || root.BaseCostAB?.isRunning?.();
  }

  function noteHitchAttack(action, actor, phase, explicitName) {
    if (!hitchEnabled || !actor) return;
    try { // Diagnostics must never interrupt an attack.
      if (hitchSuspended()) return;
      const data = action?.data, deps = root.Combat?.deps;
      const area = actor.areaId || deps?.getCurrentArea?.();
      hitchEvents.push({ at: performance.now(), area: scalar(area), phase: scalar(phase),
        actor: scalar(actor.id || actor.name) || (actor === deps?.player ? 'player' : null),
        species: scalar(actor.creatureKey || actor.rosterRecord?.appearance?.speciesId),
        attack: scalar(explicitName) || attackName(data), comboStep: numeric(data?.comboStep), actionId: numeric(action?.id) });
      if (hitchEvents.length > HITCH_EVENT_LIMIT) hitchEvents.shift();
    } catch (_) { /* Never let a debug event affect combat. */ }
  }

  // Partition the exact pre-game interval using adjacent scheduler timestamps.
  // The gap includes browser/OS work, pacing, GPU backpressure and recorder end sampling;
  // it is not a measurement of any one of those causes.
  function hitchIntervalBreakdown(start, end, area, frameId) {
    const prev=hitchTimingPrevious, next=hitchTimingFrame; // Adjacent frames only.
    if (!prev || !next || !Number.isInteger(frameId) || prev.id!==frameId-1 ||
        next.id!==frameId || prev.area!==area || next.area!==area ||
        !Number.isFinite(prev.preAt) || Math.abs(prev.preAt-start)>0.01 ||
        !Number.isFinite(end) || !Number.isFinite(prev.endMs) ||
        !Number.isFinite(next.startMs) || prev.endMs<start ||
        next.startMs<prev.endMs || next.startMs>end) return null;
    return { previousSchedulerTailMs:prev.endMs-start,
      betweenSchedulersMs:next.startMs-prev.endMs,
      currentSchedulerHeadMs:end-next.startMs,
      previousRecorderEndSampleMs:numeric(prev.recorderEndSampleMs),
      note:'Disjoint wall-time portions of the trigger interval; betweenSchedulersMs is not GPU time.' };
  }

  function activityOverlapsHitch(event, start, end) {
    // Instantaneous producer markers use the same half-open interval as duration events.
    return event.startMs===event.endMs ? event.startMs>=start && event.startMs<end :
      event.startMs<end && event.endMs>start;
  }

  function completedLungeFrames(area,at){
    return hitchTimingSlots.filter(f=>f.id!==null&&f.area===area&&f.endMs>0&&f.endMs<=at).sort((a,b)=>a.id-b.id).slice(-HITCH_PRE_FRAMES).map(serializeHitchFrame);
  }
  function notePlayerLunge(player){
    if(!hitchEnabled||hitchMode!=='lunge'||hitchSuspended()||player!==root.Combat?.deps?.player)return;
    try{
      const observedAt=performance.now(),nativeAt=Number(player.lungeOriginMs);
      const at=Number.isFinite(nativeAt)&&nativeAt>0&&nativeAt<=observedAt?nativeAt:observedAt,area=root.Combat.deps.getCurrentArea?.();
      const held=Array.from(lungeHeld.values()).filter(x=>x.area===area);
      const input=lungeInput?.area===area?lungeInput:held.length===1?held[0]:null;
      if(lungePending.length>=LUNGE_LIMIT){lungePending.shift();lungeDropped++;}
      lungePending.push({sequence:++lungeSequence,committedAtMs:at,area,frameId:hitchTimingFrame?.id??null,
        input,inputMatch:lungeInput===input&&input?'same physical callback':input?'single held combat input (correlated)':'no attributable physical edge',
        committed:compactPlayer(),serial:numeric(player._lungeSerial),observedAtMs:observedAt});
    }catch(_){} // Never let optional diagnostics change combat.
  }

  function captureGameplayHitch(ts, dt, baseline, deps, area, observedSpeed, rafInterval, frameId, lunge=null) {
    const start = performance.now(); // Self-cost is included in the report and excluded from the following sample.
    const player = deps.player;
    function collect(collection) {
      let count = 0, activeCount = 0, nearbyCount = 0;
      const activeRows = [], nearbyRows = []; // Prioritize attacks over idle actors, independently of Set insertion order.
      const radius = 40 * (deps.TILE || 1), radiusSq = radius * radius;
      for (const c of collection || []) {
        if (!c || !(c.health > 0) || (c.areaId && c.areaId !== area)) continue;
        count++;
        const active = !!(c._animalAttack || c._banditAction || c._telegraph || c.telegraphState === 'windup' || c.telegraphState === 'strike');
        const dx = c.x - player.x, dy = c.y - player.y;
        const close = Number.isFinite(dx) && Number.isFinite(dy) && dx*dx + dy*dy <= radiusSq;
        if (active) { activeCount++; if (activeRows.length < HITCH_ACTOR_LIMIT) activeRows.push(actorContext(c, player)); }
        else if (close && nearbyRows.length < HITCH_ACTOR_LIMIT) nearbyRows.push(actorContext(c, player));
        if (close) nearbyCount++;
      }
      const rows = activeRows.concat(nearbyRows.slice(0, HITCH_ACTOR_LIMIT - activeRows.length));
      return { count, activeCount, nearbyCount, rows, omittedActive: Math.max(0, activeCount - activeRows.length) };
    }
    const enemies = collect(deps.hostileObjects), companions = collect(deps.companionObjects);
    const draws = root.WorldRenderPipeline?.frameDraws?.(); // Last completed world frame, independent of the profiler toggle.
    // Drain before advancing hitch.last so records for this interval remain eligible.
    drainHitchBrowser();
    const intervalStart=ts-dt; // Exact trigger bounds, not the five-second context window.
    const preFrames=hitchTimingSlots.filter(f=>f.id!==null && f.area===area && f.id<frameId && f.endMs>0).sort((a,b)=>a.id-b.id).slice(-HITCH_PRE_FRAMES).map(serializeHitchFrame);
    const previous=preFrames.at(-1)?.frameId===frameId-1 ? preFrames.at(-1) : previousHitchTiming(frameId);
    const activities=hitchActivities.filter(e=>e.area===area && e.endMs>=intervalStart-5000 && e.startMs<=ts);
    const renderer=root.__hobunjiGameRenderer; // Capture actual renderer/settings and commit URL without arbitrary query values.
    const report = {
      captureBuild:{commit:typeof location!=='undefined'?(location.pathname||'').match(/(?:^|\/)([a-f0-9]{40})(?:\/|$)/i)?.[1]||null:null,
        renderer:renderer?.isWebGPURenderer?'webgpu-renderer':renderer?.isWebGLRenderer?'webgl-renderer':null,
        backend:scalar(renderer?.backend?.constructor?.name),pixelRatio:numeric(renderer?.getPixelRatio?.()),
        fullResidency:root.WildernessChunks?.isFullMode?.()??null,profilerEnabled,gpuSyncDiagnosticEnabled,callbackAttribution:hitchMode==='lunge'},
      intervalStartMs: intervalStart, intervalEndMs: ts,
      intervalBreakdown:hitchIntervalBreakdown(intervalStart,ts,area,frameId),
      browser: hitchBrowserReport(ts - dt),
      previousPreToPostMs: hitchPreviousStart !== null && Math.abs(hitchPreviousStart - (ts - dt)) < 0.01 ? hitchPreviousMs : null, // Not GPU time; excludes work outside the two scheduler checkpoints.
      observerCallbackMs: hitchObserverMs, // CPU wall time spent ingesting browser entries since the previous pre-game sample.
      activity: hitchActivityContext(area, ts - dt, ts),
      previousSchedulerFrame: previous,
      timeline: { triggerFrameId:numeric(frameId), preFrames,
        recoveryFrames:[], recoveryEnded:'pending', activities,
        activityInInterval:activities.filter(e=>activityOverlapsHitch(e,intervalStart,ts)),
        recoveryActivities:[], omittedRecoveryActivities:0,
        note:'Bounded completed scheduler frames preceding the trigger and six beginning with the trigger frame; frame state and render counters are sampled, not causal proof. CPU labels are inclusive; no GPU timestamps. Producer events record only primitive metadata.' },
      takenAt: new Date().toISOString(), area, frameMs: dt, rafFrameMs: rafInterval, baselineFrameMs: baseline,
      triggerFps: 1000 / dt, baselineFps: 1000 / baseline,
      hour: numeric(root.CalendarSystem?.getHour?.()), player: actorContext(player, player),
      playerMeleeThreat: scalar(root.Combat?.currentPlayerMeleeThreat?.()?.source),
      observedPlayerDisplacementPxPerSecond: observedSpeed, // Wall-clock displacement between sampled positions; may include teleports.
      enemiesInArea: enemies.count, companionsInArea: companions.count,
      enemyCounts: { active: enemies.activeCount, nearby: enemies.nearbyCount, omittedActive: enemies.omittedActive },
      companionCounts: { active: companions.activeCount, nearby: companions.nearbyCount, omittedActive: companions.omittedActive },
      enemies: enemies.rows, companions: companions.rows,
      recentAttacks: hitchEvents.filter(e => e.area === area && e.at <= ts && ts - e.at <= 2500),
      render: draws ? { calls: numeric(draws.draws), triangles: numeric(draws.triangles), renderCalls: numeric(draws.renderCalls), profilerEnabled } : null,
      note: 'Measured between pre-game callback entries; actor state is sampled after input but before the next game driver update. Recent attacks may include current-frame input and are correlations, not proof of cause. Displacement may include teleports; a very long interval may include browser or OS suspension.',
      captureCpuMs: 0,
    };
    for (const item of hitchBrowserRecent) {
      if (hitchBrowserOverlap(report, item.startMs, item.durationMs)) {
        item.detail ||= hitchBrowserDetail(item.type, item.entry, item.startMs, item.durationMs);
        attachHitchBrowser(report, item.detail);
      }
    }
    if(lunge){
      const input=lunge.input;
      report.kind='player-lunge';
      report.lunge={sequence:lunge.sequence,serial:lunge.serial,committedAtMs:lunge.committedAtMs,observedAtMs:lunge.observedAtMs,inputMatch:lunge.inputMatch,
        input:input?{source:input.source,phase:input.phase,action:input.action,atMs:input.atMs,dispatchAtMs:input.dispatchAtMs,dispatchDelayMs:input.dispatchAtMs-input.atMs,endMs:input.endMs??null,frameId:input.frameId,before:input.before,pressAtMs:input.press?.atMs??null}:null,
        inputToCommitMs:input?lunge.committedAtMs-input.atMs:null,dispatchToCommitMs:input?lunge.committedAtMs-input.dispatchAtMs:null,committed:lunge.committed,droppedPending:lungeDropped};
      report.timeline.inputPreFrames=input?.preFrames||completedLungeFrames(area,lunge.committedAtMs);
      report.timeline.inputFrameId=input?.frameId??null;
      report.timeline.triggerFrameId=lunge.frameId??frameId;
      report.timeline.note='Physical-edge snapshot and completed pre-input frames; recovery includes the committed movement frame through six non-lunging frames (bounded). CPU timings are inclusive, not GPU time.';
      // A lunge committed in the previous driver must not lose its actual movement frame.
      report.timeline.recoveryFrames=preFrames.filter(f=>f.frameId>=report.timeline.triggerFrameId);
      report.timeline.framesAfterLunge=0;
      report.intervalStartMs=Math.min(report.intervalStartMs,input?.atMs??lunge.committedAtMs);
      report.timeline.activities=hitchActivities.filter(e=>e.area===area&&e.endMs>=report.intervalStartMs-5000&&e.startMs<=ts);
      if(Number.isInteger(frameId)&&hitchTimingFrame)lungeRecoveries.push(report);
      else report.timeline.recoveryEnded='scheduler observer unavailable';
    }else report.kind='relative-hitch';
    beginGapEvidence(report,ts); // Backfill pre-input browser evidence before future recovery/late delivery.
    hitchHistory.push(report);
    const limit=hitchMode==='lunge'?LUNGE_LIMIT:HITCH_LIMIT;
    if(hitchHistory.length>limit){
      const removed=hitchHistory.shift(),index=lungeRecoveries.indexOf(removed);
      if(index>=0)lungeRecoveries.splice(index,1);
    }
    if (!lunge && Number.isInteger(frameId) && hitchTimingFrame) { if(hitchRecovery) hitchRecovery.timeline.recoveryEnded='superseded'; hitchRecovery=report; }
    else if(!lunge)report.timeline.recoveryEnded='scheduler observer unavailable';
    updateLagSnapshotStatusUI();
    report.captureCpuMs = performance.now() - start;
  }

  function advanceHitchInterval(ts) {
    hitch.last = ts;
    // Every delivered entry is complete by this checkpoint. Future intervals cannot overlap it.
    hitchBrowserRecent.length = 0;
    hitchBrowserEvictedThrough = -Infinity;
    hitchObserverMs = 0;
  }

  function lagWatchLoop(frameContext) {
    if (!hitchEnabled) return;
    if (hitchSuspended()) {
      stopHitchTimings();
      if (hitchBrowserStarted) { drainHitchBrowser(); stopHitchBrowser(); }
      if (hitch.last !== null) resetHitchBaseline();
      return;
    }
    const ts = performance.now(); // Actual callback entry, not a possibly delayed RAF timestamp; matches the Pixel Probe timing convention.
    const deps = root.Combat?.deps, area = deps?.getCurrentArea?.();
    if (!deps?.player || !area || !Number.isFinite(ts)) {
      stopHitchTimings();
      if (hitchBrowserStarted) { drainHitchBrowser(); stopHitchBrowser(); }
      if (hitch.last !== null) resetHitchBaseline();
      return;
    }
    startHitchBrowser();
    startHitchTimings(); // Reacquire after a higher-priority diagnostic releases its observer.
    if (hitch.area !== area || hitch.last === null || ts < hitch.last) {
      const pending=hitchMode==='lunge'?lungePending.filter(p=>p.area===area):[]; // Preserve a first input before the first baseline sample.
      resetHitchBaseline(); lungePending.push(...pending); hitch.area = area; hitch.last = ts;
      hitchBrowserFloor = ts; hitchPreAt = ts;
      hitch.x = numeric(deps.player.x); hitch.y = numeric(deps.player.y); return;
    }
    const dt = ts - hitch.last;
    if (dt <= 0) return;
    if (hitchTimingFrame) { hitchTimingFrame.area=area; hitchTimingFrame.preAt=ts; try { hitchTimingFrame.before=compactPlayer(); } catch (_) {} }
    hitchPreAt = ts;
    const x = numeric(deps.player.x), y = numeric(deps.player.y);
    const previousX = hitch.x, previousY = hitch.y;
    hitch.x = x; hitch.y = y;
    if (hitch.skip && hitchMode==='hitch') { hitch.skip--; advanceHitchInterval(ts); return; } // Ignore the interval containing capture/UI overhead itself.
    if (!hitch.mean) hitch.mean = dt;
    const baseline = hitch.mean;
    const ready = hitch.warm >= HITCH_WARMUP_MS && hitch.samples >= 20;
    if (hitchMode==='hitch' && !ready && dt > 5000) { resetHitchBaseline(); hitch.area = area; hitch.last = ts; hitchBrowserFloor = ts; hitchPreAt = ts; hitch.x = x; hitch.y = y; return; }
    if (dt <= baseline * 1.4) hitch.armed = true; // Require recovery before reporting another sustained slowdown.
    if(hitchMode==='lunge'){
      const pending=lungePending.splice(0);
      for(const lunge of pending)if(lunge.area===area){
        const speed=x!==null&&y!==null&&previousX!==null&&previousY!==null?Math.hypot(x-previousX,y-previousY)*1000/dt:null;
        try{captureGameplayHitch(ts,dt,baseline,deps,area,speed,numeric(frameContext?.deltaMs),frameContext?.frameId,lunge);}catch(_){}
      }
    }else if (ready && hitch.armed && dt >= baseline * 1.8 && dt - baseline >= 20 && ts - hitch.lastCapture >= HITCH_COOLDOWN_MS) {
      hitch.lastCapture = ts; hitch.armed = false;
      hitch.skip = 1;
      const observedSpeed = x !== null && y !== null && previousX !== null && previousY !== null
        ? Math.hypot(x - previousX, y - previousY) * 1000 / dt : null;
      try { captureGameplayHitch(ts, dt, baseline, deps, area, observedSpeed, numeric(frameContext?.deltaMs), frameContext?.frameId); }
      catch (_) { /* Optional diagnostics must not abort a game frame. */ }
    }
    // Warmup uses a bounded running mean; a slow first frame cannot anchor it for ten seconds.
    // After warmup, a clipped time-weighted EMA adapts to a changed normal without swallowing isolated spikes.
    if (!ready) hitch.mean += (dt - baseline) / (hitch.samples + 1);
    else hitch.mean += (Math.min(dt, baseline * 1.5) - baseline) * Math.min(1, dt / HITCH_WARMUP_MS);
    advanceHitchInterval(ts);
    hitch.samples++; hitch.warm += dt;
    if (!ready && hitch.warm >= HITCH_WARMUP_MS && hitch.samples >= 20) updateLagSnapshotStatusUI();
  }

  function setHitchEnabled(enabled) {
    enabled = !!enabled;
    if (enabled === hitchEnabled) return;
    if (!enabled) { drainHitchBrowser(); stopHitchBrowser(); stopHitchTimings(); }
    hitchEnabled = enabled;
    if(enabled&&hitchMode==='lunge')installCallbackTimeout();else callbackTimeoutRestore?.();
    hitchMenu = enabled ? document.getElementById('menuPanel') : null;
    resetHitchBaseline();
    if (hitchEnabled && !hitchRegistered) {
      root.RuntimeFrameScheduler.register(HITCH_ID, lagWatchLoop, {
        phase: 'pre-game', owner: 'PerformanceDebug',
        description: 'Opt-in relative frame hitch recorder, captures before the next gameplay update.',
      });
      root.RuntimeFrameScheduler.register(HITCH_POST_ID, finishHitchWork, {
        phase: 'post-game', owner: 'PerformanceDebug', description: 'Opt-in pre-to-post gameplay wall-time checkpoint.',
      });
      hitchRegistered = true;
    }
    if (hitchRegistered) {
      root.RuntimeFrameScheduler.setEnabled(HITCH_ID, hitchEnabled);
      root.RuntimeFrameScheduler.setEnabled(HITCH_POST_ID, hitchEnabled);
    }
    const input = document.getElementById('settingGameplayHitchRecorder');
    if (input) input.checked = hitchEnabled&&hitchMode==='hitch';
    const lungeToggle=document.getElementById('settingLungeRecorder');if(lungeToggle)lungeToggle.checked=hitchEnabled&&hitchMode==='lunge';
    updateLagSnapshotStatusUI();
  }

  function setRecorderMode(mode){
    if(mode==='off'){setHitchEnabled(false);return;}
    if(!['hitch','lunge'].includes(mode))return;
    if(hitchEnabled&&hitchMode!==mode)setHitchEnabled(false);
    hitchMode=mode;setHitchEnabled(true);
  }

  root.GameplayHitchRecorder = Object.freeze({
    isEnabled: () => hitchEnabled, isCapturingFrame: () => !!hitchTimingFrame && hitchEnabled, setEnabled: setHitchEnabled, noteAttack: noteHitchAttack,
    setMode:setRecorderMode, notePlayerLunge, noteRender:noteHitchRender, noteActivity:noteHitchActivity, beginActivity:beginHitchActivity, endActivity:endHitchActivity,
    noteMeasuredSpan(label,start,end){if(hitchEnabled&&end-start>=2)appendHitchActivity(label,null,start,end,null,null,null);}, // Synchronous producer spans; never mark async waits as CPU.
    yieldTimingObserver() { stopHitchTimings(); }, // Explicit benchmarks take priority without changing the preference.
    history: exportHitchHistory,
    summary: summarizeHitchHistory, // Compact text; pass a saved export (parsed JSON array) to summarize an old capture.
    majorGcCount: () => gcMajorCount, // Canary-detected full GCs while the recorder was timing frames.
  });
  document.addEventListener('visibilitychange', () => {
    if (!hitchEnabled) return;
    drainHitchBrowser(); stopHitchBrowser(); stopHitchTimings(); resetHitchBaseline();
  });

  function install() {
    installRafProfiler(); // Before anything else below schedules its own requestAnimationFrame loop, so those get timed consistently too.
    installMutationObserverProfiler(); // Same reasoning, for the ~24 files that instead react to DOM mutations rather than polling every frame.
    installSetIntervalProfiler(); // Same reasoning again, for the ~63 files that poll on a plain setInterval timer instead of rAF or MutationObserver.
    installSettingsUI();
    installCloudForestTuningUI();
    installCloudForestFogHook();
    setFpsEnabled(fpsEnabled);
    setProfilerEnabled(profilerEnabled);
    setBackdropBlurDisabled(backdropBlurDisabled);
    setForceHiddenPanelsEnabled(forceHiddenPanelsEnabled);
    setGpuSyncDiagnosticEnabled(gpuSyncDiagnosticEnabled);
    setTimeout(checkBakedTreeHealth, 4000);
    try{if(new URLSearchParams(location.search).get('recordLunges')==='1')setRecorderMode('lunge');}catch(_){} // Test-link opt-in.
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
})(typeof window !== 'undefined' ? window : null);
