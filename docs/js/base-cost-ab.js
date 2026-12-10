// Base cost A/B (window.BaseCostAB): where does an ordinary outdoor frame go?
//
// Separate from render-ab-benchmark.js, which compares individual past
// optimizations. This one removes one whole piece of the frame at a time and
// reports how much faster the frame gets without it, on the device that
// matters (a headless browser cannot measure a real GPU):
//   default          everything as shipped
//   renderOff        the world is not drawn at all (screen freezes for that
//                    window): what is left is game logic, UI and the browser
//   halfResolution   Settings resolution 0.5; a big gain means GPU pixel work
//                    (fill rate), not JavaScript, is the limit
//   outlinesOff      no outline / PNG depth / paint-filter passes
//   heldReplayOff    the held-item and character redraw over terrain/water is
//                    skipped (the base pass still draws everything once)
//   npcLogicOff      NPC schedules, pathing and walking paused
//   npcsHidden       NPC bodies not drawn (their logic still runs)
//   grassHidden / terrainHidden / skyHidden / rainHidden
//                    that part of the scene not drawn
// Windows are interleaved and their order rotates each round so background
// drift hits every variant equally; a settle period comes first and a second
// default window (defaultAgain) shows the noise floor. For each it reports fps, frame time, the
// game-loop (frame driver) time and the world-render CPU time; frame time minus
// driver time is roughly GPU, compositor and browser wait.
//
//   BaseCostAB.run({ rounds, framesPerWindow, variants }) -> Promise<report>
//   BaseCostAB.lastText()
// Also: menu → Debug → "⏱ Base cost A/B" (closes the menu, runs, shows a copyable report).
(() => {
  'use strict';

  if (window.BaseCostAB) return;

  let running = false;
  let lastReport = null;
  let lastText = '';
  let progress = null; // { variant, index, total } while running, for the on-screen status.

  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const round1 = value => Number((Number(value) || 0).toFixed(1));
  function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  }

  // Objects matching a name pattern are hidden only while the world renders,
  // so gameplay (collision, picking, pathing) never sees them change.
  function hideWhileDrawing(hooks, id, matches) {
    let off = null;
    return {
      id,
      apply() {
        const scene = window.GridTileAccessors?.getActiveScene?.();
        const targets = [];
        scene?.traverse?.(object => { if (object !== scene && matches(object)) targets.push(object); });
        off = hooks.register({
          id: 'base-cost-ab-' + id, owner: 'base-cost-ab.js', order: 1, scope: 'frame',
          before: () => {
            const was = targets.map(object => object.visible);
            for (const object of targets) object.visible = false;
            return was;
          },
          after: (_ctx, was) => { if (Array.isArray(was)) targets.forEach((object, i) => { object.visible = was[i]; }); },
        });
        return targets.length;
      },
      undo() { off?.(); off = null; },
    };
  }

  function resolutionSelect() {
    const select = document.getElementById('settingResolution');
    return select && [...select.options].some(option => option.value === '0.5') ? select : null;
  }
  function setResolution(select, value) {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function buildVariants(state) {
    const hooks = window.RenderHooks;
    const pipeline = window.WorldRenderPipeline;
    const variants = [{ id: 'default', apply() {}, undo() {} }];
    variants.push({
      id: 'renderOff',
      apply() { state.skipRender = true; },
      undo() { state.skipRender = false; },
    });
    const resolution = resolutionSelect();
    const resolutionBefore = resolution?.value ?? null;
    if (resolution && resolutionBefore !== '0.5') {
      variants.push({ id: 'halfResolution', apply: () => setResolution(resolution, '0.5'), undo: () => setResolution(resolution, resolutionBefore) });
      state.restore.push(() => { if (resolution.value !== resolutionBefore) setResolution(resolution, resolutionBefore); });
    }
    const debug = window.__hobunjiFurnitureDebug;
    if (typeof debug?.setOutlines === 'function' && debug.outlinesSetting === true) {
      variants.push({ id: 'outlinesOff', apply: () => debug.setOutlines(false), undo: () => debug.setOutlines(true) });
      state.restore.push(() => debug.setOutlines(true));
    }
    const held = window.HeldObjectRenderOrder;
    if (typeof held?.setDiagnosticBypass === 'function') {
      variants.push({ id: 'heldReplayOff', apply: () => held.setDiagnosticBypass(true), undo: () => held.setDiagnosticBypass(false) });
      state.restore.push(() => held.setDiagnosticBypass(false));
    }
    const switchbox = window.DevTestingSwitchbox?.flags;
    if (switchbox && switchbox.noNpcBehavior !== true) {
      variants.push({ id: 'npcLogicOff', apply() { switchbox.noNpcBehavior = true; }, undo() { switchbox.noNpcBehavior = false; } });
      state.restore.push(() => { switchbox.noNpcBehavior = false; });
    }
    if (hooks?.register) {
      const named = (...patterns) => object => patterns.some(pattern => pattern.test(object.name || ''));
      variants.push(
        hideWhileDrawing(hooks, 'npcsHidden', named(/^npc_walker_/)),
        hideWhileDrawing(hooks, 'grassHidden', named(/^grass_billboard_render_chunks$/, /^grass_chunk/)),
        hideWhileDrawing(hooks, 'terrainHidden', named(/^zone_floor__spatial_chunk/, /^farm_tile_render_batches$/, /^TownPathFallback__spatial_chunk/)),
        hideWhileDrawing(hooks, 'skyHidden', named(/^hobunji_dynamic_skydome$/)),
      );
      const rain = window.GridTileAccessors?.getActiveScene?.()?.getObjectByName?.('world_rain_planes');
      if (rain?.visible) variants.push(hideWhileDrawing(hooks, 'rainHidden', named(/^world_rain_planes$/)));
    }
    return variants;
  }

  // Where a frame's time goes, beyond the game loop: the scheduler's whole
  // requestAnimationFrame callback (input, pre-game, game loop, post-game), and
  // the browser's own rendering steps after it (style, layout, paint, commit),
  // timed by a message posted when the callback ends -- it is delivered once
  // those steps have run. Interval minus both is time nothing in this tab was
  // working: waiting on the GPU, on vsync, or on a browser frame-rate cap.
  function makeFrameSplitter() {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    let sink = null, diag = null, begunAt = 0, postedAt = 0, postedSink = null;
    if (channel) channel.port1.onmessage = () => { postedSink?.after.push(performance.now() - postedAt); postedSink = null; };
    return {
      set sink(value) { sink = value; },
      set diag(value) { diag = value; },
      observer: {
        beginFrame: () => { begunAt = performance.now(); },
        driver: ms => { sink?.driver.push(ms); },
        subscriber: (id, phase, ms) => { if (diag) diag.subscribers.set(`${phase}/${id}`, (diag.subscribers.get(`${phase}/${id}`) || 0) + ms); },
        endFrame: () => {
          if (!sink) return;
          if (diag) diag.frames++;
          const now = performance.now();
          sink.raf.push(now - begunAt);
          if (channel && !postedSink) { postedAt = now; postedSink = sink; channel.port2.postMessage(0); }
        },
      },
      close() { if (channel) { channel.port1.onmessage = null; channel.port1.close(); } },
    };
  }

  function breakdownLines(diag) {
    const frames = Math.max(1, diag.frames);
    const top = (map, n, value = v => v) => [...map.entries()].sort((a, b) => value(b[1]) - value(a[1])).slice(0, n);
    const lines = [];
    if (diag.passes.size) {
      const passes = top(diag.passes, 12, e => e.ms);
      const total = passes.reduce((sum, [, e]) => sum + e.ms, 0) / frames;
      lines.push(`default render by pass (CPU ms / draws / renders per frame; total ${round1(total)} ms): ${passes.map(([k, e]) => `${k} ${round1(e.ms / frames)}/${round1(e.draws / frames)}d/${round1(e.renders / frames)}r`).join('; ')}`);
    }
    if (diag.subscribers.size) {
      lines.push(`default frame work outside the game loop (ms per frame): ${top(diag.subscribers, 10).map(([k, ms]) => `${k} ${round1(ms / frames)}`).join('; ')}`);
    }
    if (diag.domRecords) {
      lines.push(`default page writes: ${round1(diag.domRecords / frames)} DOM changes per frame; top: ${top(diag.dom, 12).map(([k, n]) => `${k} ×${round1(n / frames)}`).join('; ')}`);
    }
    return lines;
  }

  async function run(options = {}) {
    if (running) throw new Error('Base cost A/B already running.');
    const pipeline = window.WorldRenderPipeline;
    if (!pipeline?.renderFrame || !window.RenderHooks?.register) throw new Error('WorldRenderPipeline / RenderHooks not loaded.');
    const rounds = Math.max(1, Math.min(6, Number(options.rounds) || 3));
    const framesPerWindow = Math.max(15, Math.min(300, Number(options.framesPerWindow) || 40));
    const warmupFrames = 15; // Resolution and outline switches reallocate targets; keep that hitch out of the window.
    const settleFrames = Math.max(0, Number(options.settleFrames ?? 90)); // Closing the menu resumes the game; its catch-up work skewed the first window.
    running = true;
    const state = { skipRender: false, restore: [] };
    const originalRenderFrame = pipeline.renderFrame;
    let current = null; // Sink of the window being measured.
    pipeline.renderFrame = function baseCostRenderFrame(now) {
      if (state.skipRender) return undefined;
      const start = performance.now();
      try { return originalRenderFrame.call(this, now); }
      finally { current?.render.push(performance.now() - start); }
    };
    // The scheduler allows one timing observer; the Pixel Probe's performance
    // window may hold it, in which case only frame and render times are reported.
    const splitter = makeFrameSplitter();
    // Breakdown of the as-shipped windows only: render time and draws per
    // pipeline pass, per-subscriber scheduler time outside the game loop, and
    // which page elements are written to each frame (the browser column).
    const diag = { frames: 0, passes: new Map(), subscribers: new Map(), dom: new Map(), domRecords: 0, collecting: false };
    const passHookOff = window.RenderHooks.register({
      id: 'base-cost-ab-passes', owner: 'base-cost-ab.js', order: 1e9,
      before: ctx => {
        if (!diag.collecting) return null;
        const info = ctx?.renderer?.info?.render;
        return { start: performance.now(), draws0: Number(info?.drawCalls ?? info?.calls) || 0 };
      },
      afterRender: (ctx, state) => {
        if (!state) return;
        const ms = performance.now() - state.start;
        const info = ctx?.renderer?.info?.render;
        const draws1 = Number(info?.drawCalls ?? info?.calls) || 0;
        const key = (pipeline.currentPass?.() || 'other') + (ctx?.depth > 0 ? ' (nested)' : '');
        const entry = diag.passes.get(key) || { ms: 0, draws: 0, renders: 0 };
        entry.ms += ms;
        entry.draws += draws1 >= state.draws0 ? draws1 - state.draws0 : draws1;
        entry.renders++;
        diag.passes.set(key, entry);
      },
    });
    const elementKey = node => {
      const element = node?.nodeType === 1 ? node : node?.parentElement;
      const owner = element?.closest?.('[id]');
      return owner ? '#' + owner.id : (element?.className && typeof element.className === 'string' ? '.' + element.className.split(' ')[0] : element?.tagName?.toLowerCase() || '?');
    };
    const domObserver = typeof MutationObserver === 'function' ? new MutationObserver(records => {
      if (!diag.collecting) return;
      diag.domRecords += records.length;
      for (const record of records) {
        if (record.target?.id === 'baseCostAbOverlay' || record.target?.closest?.('#baseCostAbOverlay')) continue;
        const key = `${elementKey(record.target)} ${record.type === 'attributes' ? record.attributeName : record.type}`;
        diag.dom.set(key, (diag.dom.get(key) || 0) + 1);
      }
    }) : null;
    domObserver?.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    window.GameplayHitchRecorder?.yieldTimingObserver?.();
    const releaseObserver = window.RuntimeFrameScheduler?.registerTimingObserver?.(splitter.observer) || null;
    const variants = buildVariants(state);
    // A second, identical default window per round: the difference between the two defaults is the noise floor.
    variants.splice(1, 0, { id: 'defaultAgain', apply() {}, undo() {} });
    const wanted = Array.isArray(options.variants) ? options.variants : null;
    const active = variants.filter(v => v.id === 'default' || v.id === 'defaultAgain' || !wanted || wanted.includes(v.id));
    const emptySink = () => ({ intervals: [], render: [], driver: [], raf: [], after: [], hidden: null });
    const results = Object.fromEntries(active.map(v => [v.id, emptySink()]));
    const area = window.__hobunjiFurnitureDebug?.currentArea?.() || null;
    try {
      options.onProgress?.({ variant: 'settling', index: 0, total: rounds * active.length });
      for (let i = 0; i < settleFrames; i++) await nextFrame();
      let step = 0;
      for (let round = 0; round < rounds; round++) {
        const order = active.map((_, i) => active[(i + round) % active.length]);
        for (const variant of order) {
          progress = { variant: variant.id, index: ++step, total: rounds * active.length };
          options.onProgress?.(progress);
          const hidden = variant.apply();
          if (typeof hidden === 'number') results[variant.id].hidden = hidden;
          try {
            current = null;
            splitter.sink = null;
            for (let i = 0; i < warmupFrames; i++) await nextFrame();
            const sink = results[variant.id];
            current = sink;
            splitter.sink = sink;
            if (variant.id === 'default' || variant.id === 'defaultAgain') { diag.collecting = true; splitter.diag = diag; }
            let previous = await nextFrame();
            for (let i = 0; i < framesPerWindow; i++) {
              const now = await nextFrame();
              sink.intervals.push(now - previous);
              previous = now;
            }
          } finally {
            current = null;
            splitter.sink = null;
            splitter.diag = null;
            diag.collecting = false;
            variant.undo();
          }
        }
      }
    } finally {
      current = null;
      progress = null;
      releaseObserver?.();
      splitter.close();
      passHookOff?.();
      domObserver?.disconnect();
      pipeline.renderFrame = originalRenderFrame;
      for (const restore of state.restore) { try { restore(); } catch (_) {} }
      running = false;
    }

    const opt = values => values.length ? round1(mean(values)) : null;
    const summarize = data => {
      const avg = mean(data.intervals);
      const raf = opt(data.raf), after = opt(data.after);
      return {
        fps: round1(1000 / Math.max(0.001, avg)),
        frameMs: round1(avg),
        medianFrameMs: round1(percentile(data.intervals, 0.5)),
        trimFrameMs: round1(mean(data.intervals.slice().sort((a, b) => a - b).slice(0, Math.max(1, Math.ceil(data.intervals.length * 0.9))))), // Slowest 10% dropped: random hitches dominated the mean.
        p95FrameMs: round1(percentile(data.intervals, 0.95)),
        p90FrameMs: round1(percentile(data.intervals, 0.9)),
        minFrameMs: round1(percentile(data.intervals, 0)),
        driverMs: opt(data.driver),
        rafMs: raf,
        browserMs: after,
        idleMs: raf != null && after != null ? round1(Math.max(0, avg - raf - after)) : null,
        renderMs: opt(data.render),
        hiddenObjects: data.hidden,
      };
    };
    const summary = Object.fromEntries(Object.entries(results).map(([id, data]) => [id, summarize(data)]));
    const pooled = emptySink(); // Baseline: both default windows of every round.
    for (const id of ['default', 'defaultAgain']) for (const key of ['intervals', 'render', 'driver', 'raf', 'after']) pooled[key].push(...(results[id]?.[key] || []));
    const base = summarize(pooled);
    const noiseMs = round1(Math.abs((summary.default?.trimFrameMs || 0) - (summary.defaultAgain?.trimFrameMs || 0)));
    for (const [id, row] of Object.entries(summary)) {
      if (id === 'default' || id === 'defaultAgain') continue;
      row.savesMs = round1(base.trimFrameMs - row.trimFrameMs); // Compared on the trimmed mean; see noiseMs for what counts as real.
      row.savesPct = Math.round((base.trimFrameMs - row.trimFrameMs) / Math.max(0.001, base.trimFrameMs) * 100);
      row.significant = Math.abs(row.savesMs) > noiseMs;
    }
    // Frame pacing: a frame interval stuck near a multiple of the shortest one
    // while the tab was idle for much of it points at vsync or a frame-rate cap.
    const all = Object.values(results).flatMap(data => data.intervals);
    const vsync = percentile(all, 0.02) || 16.7;
    const bucket = n => all.filter(ms => Math.round(ms / vsync) === n).length;
    const pacing = { vsyncMs: round1(vsync), oneVsync: bucket(1), twoVsyncs: bucket(2), threeVsyncs: bucket(3), more: all.filter(ms => Math.round(ms / vsync) > 3).length, total: all.length };
    const renderer = window.__hobunjiGameRenderer;
    lastReport = {
      at: new Date().toISOString(),
      area,
      renderer: window.HobunjiRenderer?.backendOf?.(renderer) || 'unavailable', // Distinguish WebGPU from its WebGL2 fallback.
      devicePixelRatio: window.devicePixelRatio,
      rounds,
      framesPerWindow,
      baseline: base,
      noiseMs,
      pacing,
      variants: summary,
    };
    const describe = {
      defaultAgain: 'same as default (noise check)',
      renderOff: 'world not drawn (logic + UI + browser only)',
      halfResolution: 'half resolution (GPU pixel work)',
      outlinesOff: 'outline/depth/paint passes off',
      heldReplayOff: 'held-item/character redraw off',
      npcLogicOff: 'NPC logic paused',
      npcsHidden: 'NPC bodies not drawn',
      grassHidden: 'grass not drawn',
      terrainHidden: 'ground not drawn',
      skyHidden: 'sky not drawn',
      rainHidden: 'rain not drawn',
    };
    const ms = value => value == null ? '-' : String(value);
    const fmt = (id, row) => `${id.padEnd(15)} ${String(row.fps).padStart(5)} fps  frame ${row.frameMs} (trim ${row.trimFrameMs}, med ${row.medianFrameMs}, p90 ${row.p90FrameMs}, p95 ${row.p95FrameMs})`
      + `  loop ${ms(row.driverMs)}  rAF ${ms(row.rafMs)}  browser ${ms(row.browserMs)}  idle ${ms(row.idleMs)}  render ${ms(row.renderMs)}`
      + `${row.savesMs != null ? `  → saves ${row.savesMs} ms (${row.savesPct}%)${row.significant ? '' : ' ~noise'}` : ''}`
      + `${row.hiddenObjects != null ? `  [${row.hiddenObjects} objects]` : ''}${describe[id] ? `  ${describe[id]}` : ''}`;
    const others = Object.entries(summary).filter(([id]) => id !== 'default' && id !== 'defaultAgain').sort((a, b) => b[1].savesMs - a[1].savesMs);
    lastText = [
      `Base cost A/B — ${lastReport.at} — area ${area} — ${lastReport.renderer} @ dpr ${round1(lastReport.devicePixelRatio)}`,
      fmt('BASELINE', base) + `  (both default windows; trimmed-mean noise between them ${noiseMs} ms)`,
      fmt('default', summary.default),
      fmt('defaultAgain', summary.defaultAgain),
      ...others.map(([id, row]) => fmt(id, row)),
      ...breakdownLines(diag),
      `pacing: shortest frames ≈ ${pacing.vsyncMs} ms; of ${pacing.total} frames ${pacing.oneVsync} took 1×, ${pacing.twoVsyncs} 2×, ${pacing.threeVsyncs} 3×, ${pacing.more} more.`,
      `columns (ms): loop = game loop; rAF = whole frame callback (loop + input/pre/post-game work); browser = style/layout/paint after it; idle = frame − rAF − browser (GPU, vsync or a frame-rate cap).`,
      `${rounds} rounds × ${framesPerWindow} frames per variant, interleaved after ${settleFrames} settle frames.`,
      navigator.userAgent,
    ].join('\n');
    return lastReport;
  }


  // Guided lunge A/B: use actual gameplay attacks, never teleport or synthesize input.
  // The normal lunge supplies a frame-indexed camera path; other windows match its length.
  let movementSession = null; // Non-null only while the shared scheduler observer is leased.
  function movementCameraSample(lunging) {
    const s = movementSession;
    if (!s || !s.frame) return null;
    if (s.phase === 'cameraOnly') return s.settle ? s.rows.normal[0]?.before.camera || null : s.rows.normal[Math.min(s.rows.normal.length - 1, s.rows.cameraOnly.length)]?.after.camera || null;
    if (s.phase === 'playerOnly' && !s.settle && (s.started || lunging || s.frame.before.lunging)) {
      if (!s.anchor) s.anchor = s.frame.before.camera; // First lunge frame's pre-movement pose.
      return s.anchor;
    }
    return null;
  }
  function cancelMovement(reason = 'Cancelled') { movementSession?.finish(new Error(reason)); }

  async function runMovement(options = {}) {
    if (running || window.RenderABBenchmark?.isRunning?.() || window.ProbePerformanceCapture?.active) throw new Error('Another performance capture is active.');
    const getState = window.__hobunjiFurnitureDebug?.movementABState;
    const scheduler = window.RuntimeFrameScheduler, pipeline = window.WorldRenderPipeline;
    const initial = getState?.(); // No diagnostic starts during a loading screen, interaction or other camera owner.
    if (!initial?.valid || initial.lunging || !scheduler?.registerTimingObserver || !pipeline?.renderFrame) throw new Error('Enter ordinary gameplay, stand still, and try again.');
    const rows = { normal: [], stationary: [], cameraOnly: [], playerOnly: [] }; // At most 60 frames per condition.
    const phases = Object.keys(rows);
    const originalRender = pipeline.renderFrame;
    const loaf = []; // Bounded browser evidence; absent entries are not treated as zero cost.
    let browserObserver = null, release = null, timer = null, renderWrapper = null; // Exact wrapper identity for transactional restoration.
    const s = { phase: 'normal', settle: 12, started: false, anchor: null, frame: null, pending: null, advance: false, quiet: 0, rows, finish: null };
    const tell = message => options.onProgress?.(message);
    const instructions = {
      normal: '1/4 Normal: perform ONE lunge in a clear direction, then release all controls.',
      stationary: '2/4 Stationary: leave all controls alone.',
      cameraOnly: '3/4 Camera only: leave all controls alone; replaying the first lunge camera path.',
      playerOnly: '4/4 Player only: perform ONE comparable lunge, then release all controls. Camera will hold still.',
    };
    const valid = state => state?.valid && state.area === initial.area && state.mode === initial.mode;
    const visibility = () => { if (document.hidden) cancelMovement('Tab hidden; capture cancelled.'); };
    const escape = event => { if (event.key === 'Escape') cancelMovement('Cancelled with Escape.'); };
    running = true; movementSession = s;
    try {
      await new Promise((resolve, reject) => {
        let finished = false; // Cancellation and scheduler completion can both reach the same release path.
        s.finish = error => { if (finished) return; finished = true; movementSession = null; if (error) reject(error); else resolve(); };
        const notify = message => { try { tell(message); } catch (error) { s.finish(error); } };
        const collectBrowser = entries => { for (const e of entries) {
          if (loaf.length >= 512) break;
          loaf.push({ startMs: e.startTime, durationMs: e.duration, renderStartMs: e.renderStart, styleStartMs: e.styleAndLayoutStart, styleToEndMs: e.styleAndLayoutStart > 0 ? Math.max(0, e.startTime + e.duration - e.styleAndLayoutStart) : null });
        } };
        s.drainBrowser = () => { if (browserObserver) collectBrowser(browserObserver.takeRecords()); }; // Drain delivered and queued entries on completion.
        if (typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')) {
          try { browserObserver = new PerformanceObserver(list => collectBrowser(list.getEntries())); browserObserver.observe({ type: 'long-animation-frame', buffered: false }); }
          catch (_) { browserObserver?.disconnect(); browserObserver = null; }
        }
        window.GameplayHitchRecorder?.yieldTimingObserver?.();
        release = scheduler.registerTimingObserver({
          beginFrame(timestamp, id) {
            if (finished) return;
            try {
              const now = performance.now(); // Scheduler start, independent of the browser's rAF timestamp.
              if (s.pending) { s.pending.intervalMs = now - s.pending.startMs; s.pending = null; }
              if (s.advance) {
                const next = phases[phases.indexOf(s.phase) + 1];
                if (!next) { s.drainBrowser(); s.finish(); return; }
                s.phase = next; s.settle = 12; s.started = false; s.anchor = null; s.quiet = 0; s.advance = false;
                notify('Preparing ' + next + ' — leave controls alone…');
                if (finished) return;
              }
              const before = getState();
              if (!valid(before)) { s.finish(new Error('Area, camera mode or gameplay state changed; capture cancelled.')); return; }
              s.frame = { id, timestamp, startMs: now, before, after: null, driverMs: null, schedulerMs: null, renderMs: 0, renderCalls: 0, intervalMs: null };
            } catch (error) { s.finish(error); }
          },
          driver(ms, completed) { if (s.frame) { s.frame.driverMs = ms; s.frame.driverCompleted = completed; } },
          endFrame() {
            if (finished || !s.frame) return;
            try {
              const frame = s.frame;
              frame.schedulerMs = performance.now() - frame.startMs;
              frame.after = getState();
              s.frame = null;
              if (!valid(frame.after) || !frame.driverCompleted || !frame.renderCalls) { s.finish(new Error('World render interrupted; capture cancelled.')); return; }
              if (s.settle) {
                if (frame.before.lunging || frame.after.lunging) { s.finish(new Error('Wait for the lunge prompt before attacking.')); return; }
                if (--s.settle === 0) notify(instructions[s.phase]);
                return;
              }
              const lunge = frame.before.lunging || frame.after.lunging;
              const manual = s.phase === 'normal' || s.phase === 'playerOnly';
              if (manual && !s.started) { if (!lunge) return; s.started = true; }
              if (!manual && lunge) { s.finish(new Error('Unexpected lunge during a stationary window.')); return; }
              rows[s.phase].push(frame); s.pending = frame;
              if (s.phase === 'normal') {
                s.quiet = frame.after.lunging ? 0 : s.quiet + 1;
                s.advance = s.quiet >= 6 || rows.normal.length >= 60;
              } else s.advance = rows[s.phase].length >= rows.normal.length;
            } catch (error) { s.finish(error); }
          },
        });
        if (!release) { s.finish(new Error('Frame timing observer is busy.')); return; }
        renderWrapper = function movementABRender(now) {
          const frame = s.frame; // Timings remain scoped to the same scheduler frame, including any extra render.
          const start = frame ? performance.now() : 0;
          try { return originalRender.call(this, now); }
          finally { if (frame) { frame.renderMs += performance.now() - start; frame.renderCalls++; } }
        };
        pipeline.renderFrame = renderWrapper;
        document.addEventListener('visibilitychange', visibility);
        document.addEventListener('keydown', escape);
        timer = setTimeout(() => s.finish(new Error('Movement benchmark timed out.')), 120000); // One active-session watchdog, not a recurring timer.
        notify('Preparing normal lunge — leave controls alone…');
      });
      // A frame's scheduler-to-scheduler interval belongs to the preceding sampled frame.
      const distance = (a, b, keys) => Math.hypot(...keys.map(key => b[key] - a[key]));
      const summarize = list => {
        const intervals = list.map(f => f.intervalMs).filter(Number.isFinite);
        const average = key => round1(mean(list.map(f => f[key]).filter(Number.isFinite)));
        const start = list[0].startMs, end = list.at(-1).startMs + list.at(-1).intervalMs;
        const browser = loaf.filter(e => e.startMs >= start && e.startMs < end);
        const styles = browser.map(e => e.styleToEndMs).filter(Number.isFinite);
        return {
          frames: list.length, fps: round1(1000 / Math.max(.001, mean(intervals))), frameMs: round1(mean(intervals)), p90Ms: round1(percentile(intervals, .9)), maxMs: round1(Math.max(...intervals)),
          schedulerMs: average('schedulerMs'), driverMs: average('driverMs'), renderMs: average('renderMs'),
          gapMs: round1(mean(list.map(f => Math.max(0, f.intervalMs - f.schedulerMs)))),
          playerTravelPx: round1(list.reduce((n, f) => n + distance(f.before, f.after, ['x','y']), 0)),
          cameraTravelTiles: round1(list.reduce((n, f) => n + distance(f.before.camera, f.after.camera, ['x','y','z']), 0)),
          cameraRotationRad: round1(list.reduce((n, f) => { const a = f.before.camera, b = f.after.camera; return n + 2 * Math.acos(Math.min(1, Math.abs(a.qx*b.qx+a.qy*b.qy+a.qz*b.qz+a.qw*b.qw))); }, 0)),
          lungeFrames: list.filter(f => f.before.lunging || f.after.lunging).length, attack: list.find(f => f.after.attack)?.after.attack || null,
          stillLunging: list.at(-1).after.lunging, startPlayer: { x: list[0].before.x, y: list[0].before.y }, endPlayer: { x: list.at(-1).after.x, y: list.at(-1).after.y },
          longAnimationFrames: browser.length, styleToEndMeanMs: styles.length ? round1(mean(styles)) : null, styleSamples: styles.length,
        };
      };
      const variants = Object.fromEntries(phases.map(id => [id, summarize(rows[id])]));
      const warnings = []; // Explicit contamination checks, not hidden filtering.
      for (const id of ['stationary','cameraOnly']) if (variants[id].playerTravelPx > 1) warnings.push(id + ': player moved.');
      if (variants.stationary.cameraTravelTiles > .1 || variants.stationary.cameraRotationRad > .1) warnings.push('Stationary camera did not fully settle.');
      if (variants.playerOnly.cameraTravelTiles > .1 || variants.playerOnly.cameraRotationRad > .1) warnings.push('Fixed camera moved.');
      if (variants.normal.playerTravelPx < 1 || variants.playerOnly.playerTravelPx < 1) warnings.push('A lunge did not move the player.');
      if (variants.normal.attack !== variants.playerOnly.attack) warnings.push('Different attack labels; compare with caution.');
      if (variants.normal.stillLunging || variants.playerOnly.stillLunging) warnings.push('A lunge exceeded its sample window.');
      if (Math.abs(variants.normal.playerTravelPx - variants.playerOnly.playerTravelPx) > Math.max(5, variants.normal.playerTravelPx * .15)) warnings.push('Lunge travel differs by more than 15%.');
      if (Math.abs(variants.normal.cameraTravelTiles - variants.cameraOnly.cameraTravelTiles) > .2) warnings.push('Camera replay travel differs; inspect raw poses.');
      lastReport = { kind: 'movement-camera-ab', at: new Date().toISOString(), area: initial.area, cameraMode: initial.mode, tileSize: initial.tileSize, renderer: window.HobunjiRenderer?.backendOf?.(window.__hobunjiGameRenderer) || null, dpr: window.devicePixelRatio, browserLoafSupported: !!browserObserver, browserEntriesCapped: loaf.length >= 512, variants, warnings, rows, browser: loaf, notes: ['Matched frame counts, not matched real-time durations. Camera path is replayed by frame index, in absolute world coordinates; the actor remains at the end of the first lunge. The two player lunges are manual, not identical scripted inputs. No GPU synchronization; scheduler gap and LoAF style-to-end are not GPU timings.'] };
      lastText = JSON.stringify(lastReport, null, 2);
      return lastReport;
    } finally {
      movementSession = null; running = false;
      release?.(); browserObserver?.disconnect();
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility); document.removeEventListener('keydown', escape);
      if (renderWrapper && pipeline.renderFrame === renderWrapper) pipeline.renderFrame = originalRender;
      // No player coordinates or persistent camera settings were changed. The normal follow owner resumes next frame.
    }
  }

  async function runMovementFromMenu() {
    if (running) return;
    if (document.getElementById('menuPanel')?.classList.contains('open')) document.getElementById('mpClose')?.click();
    const status = message => {
      showStatus(message);
      const cancel = document.createElement('button'); // Mobile-accessible cancellation throughout the guided run.
      cancel.type = 'button'; cancel.textContent = 'Cancel'; cancel.style.marginLeft = '8px';
      cancel.addEventListener('click', () => cancelMovement());
      overlay().appendChild(cancel);
    };
    try { await runMovement({ onProgress: status }); showReport(lastText, 'Movement / camera A/B done'); }
    catch (error) { showReport(String(error?.message || error), 'Movement / camera A/B stopped'); }
  }

  // ── Debug tab button + on-screen status/report ─────────────────────────
  function overlay() {
    let box = document.getElementById('baseCostAbOverlay');
    if (box) return box;
    box = document.createElement('div');
    box.id = 'baseCostAbOverlay';
    box.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:70;max-width:min(94vw,760px);background:rgba(10,14,10,.94);border:1px solid rgba(163,230,53,.5);border-radius:10px;padding:8px 12px;font:12px/1.4 monospace;color:#a3e635;display:none';
    document.body.appendChild(box);
    return box;
  }
  function showStatus(text) {
    const box = overlay();
    box.replaceChildren(document.createTextNode(text));
    box.style.display = 'block';
  }
  function showReport(text, heading = 'Base cost A/B done') {
    const box = overlay();
    const area = document.createElement('textarea');
    area.readOnly = true;
    area.value = text;
    area.style.cssText = 'display:block;width:min(90vw,740px);height:min(50vh,320px);background:#0b0f0b;color:#d9f99d;border:1px solid rgba(163,230,53,.35);border-radius:6px;font:11px/1.35 monospace;white-space:pre;margin:6px 0';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = 'Copy';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    for (const button of [copy, close]) button.style.cssText = 'font-size:12px;padding:3px 12px;margin-right:6px;background:rgba(163,230,53,.15);border:1px solid rgba(163,230,53,.4);border-radius:6px;color:#a3e635;cursor:pointer';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied'; }
      catch (_) { area.focus(); area.select(); try { document.execCommand('copy'); copy.textContent = 'Copied'; } catch (__) { copy.textContent = 'Select + copy'; } }
    });
    close.addEventListener('click', () => { box.style.display = 'none'; box.replaceChildren(); });
    box.replaceChildren(document.createTextNode(heading), area, copy, close);
    box.style.display = 'block';
  }

  async function runFromMenu() {
    if (running) return;
    if (document.getElementById('menuPanel')?.classList.contains('open')) document.getElementById('mpClose')?.click(); // An open menu pauses the game and throttles the world render.
    showStatus('Base cost A/B: stand still and leave the controls alone (about a minute and a half)…');
    try {
      await new Promise(resolve => setTimeout(resolve, 1500));
      await run({ onProgress: p => showStatus(`Base cost A/B ${p.index}/${p.total}: ${p.variant} — stand still…`) });
      window.__farmLog?.(lastText, 'info');
      showReport(lastText);
    } catch (error) {
      showStatus(`Base cost A/B failed: ${error?.message || error}`);
      setTimeout(() => { overlay().style.display = 'none'; }, 5000);
    }
  }

  function installButton() {
    if (document.getElementById('debugBaseCostAbBtn')) return true;
    const anchor = document.getElementById('debugProbeArmBtn');
    if (!anchor) return false;
    const button = document.createElement('button');
    button.id = 'debugBaseCostAbBtn';
    button.type = 'button';
    button.title = 'Turns off one part of the frame at a time (drawing, outlines, held-item redraw, NPCs, grass, ground, sky...) and reports what each costs on this device';
    button.textContent = '⏱ Base cost A/B';
    button.style.cssText = anchor.style.cssText;
    button.addEventListener('click', runFromMenu);
    anchor.insertAdjacentElement('afterend', button);
    const movement = document.createElement('button'); // Reuses the existing Debug tab and report overlay.
    movement.id = 'debugMovementCameraAbBtn'; movement.type = 'button';
    movement.textContent = '⏱ Movement / camera A/B';
    movement.title = 'Guided two-lunge test: normal, stationary, camera replay, and fixed camera.';
    movement.style.cssText = anchor.style.cssText;
    movement.addEventListener('click', runMovementFromMenu);
    button.insertAdjacentElement('afterend', movement);
    return true;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installButton, { once: true });
  else installButton();

  window.DevCompanion?.registerCommand?.('base-cost-ab', options => run(options).then(() => ({ report: lastReport, text: lastText })));

  window.BaseCostAB = Object.freeze({
    run,
    runFromMenu,
    runMovement,
    runMovementFromMenu,
    movementCameraSample,
    cancelMovement,
    isRunning: () => running,
    progress: () => progress,
    lastReport: () => lastReport,
    lastText: () => lastText,
  });
})();
