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
    let sink = null, begunAt = 0, postedAt = 0, postedSink = null;
    if (channel) channel.port1.onmessage = () => { postedSink?.after.push(performance.now() - postedAt); postedSink = null; };
    return {
      set sink(value) { sink = value; },
      observer: {
        beginFrame: () => { begunAt = performance.now(); },
        driver: ms => { sink?.driver.push(ms); },
        endFrame: () => {
          if (!sink) return;
          const now = performance.now();
          sink.raf.push(now - begunAt);
          if (channel && !postedSink) { postedAt = now; postedSink = sink; channel.port2.postMessage(0); }
        },
      },
      close() { if (channel) { channel.port1.onmessage = null; channel.port1.close(); } },
    };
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
            let previous = await nextFrame();
            for (let i = 0; i < framesPerWindow; i++) {
              const now = await nextFrame();
              sink.intervals.push(now - previous);
              previous = now;
            }
          } finally {
            current = null;
            splitter.sink = null;
            variant.undo();
          }
        }
      }
    } finally {
      current = null;
      progress = null;
      releaseObserver?.();
      splitter.close();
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
    const noiseMs = round1(Math.abs((summary.default?.frameMs || 0) - (summary.defaultAgain?.frameMs || 0)));
    for (const [id, row] of Object.entries(summary)) {
      if (id === 'default' || id === 'defaultAgain') continue;
      row.savesMs = round1(base.frameMs - row.frameMs);
      row.savesPct = Math.round((base.frameMs - row.frameMs) / Math.max(0.001, base.frameMs) * 100);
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
      renderer: renderer?.isWebGPURenderer ? 'webgpu' : 'webgl',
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
    const fmt = (id, row) => `${id.padEnd(15)} ${String(row.fps).padStart(5)} fps  frame ${row.frameMs} (med ${row.medianFrameMs}, p90 ${row.p90FrameMs})`
      + `  loop ${ms(row.driverMs)}  rAF ${ms(row.rafMs)}  browser ${ms(row.browserMs)}  idle ${ms(row.idleMs)}  render ${ms(row.renderMs)}`
      + `${row.savesMs != null ? `  → saves ${row.savesMs} ms (${row.savesPct}%)` : ''}`
      + `${row.hiddenObjects != null ? `  [${row.hiddenObjects} objects]` : ''}${describe[id] ? `  ${describe[id]}` : ''}`;
    const others = Object.entries(summary).filter(([id]) => id !== 'default' && id !== 'defaultAgain').sort((a, b) => b[1].savesMs - a[1].savesMs);
    lastText = [
      `Base cost A/B — ${lastReport.at} — area ${area} — ${lastReport.renderer} @ dpr ${round1(lastReport.devicePixelRatio)}`,
      fmt('BASELINE', base) + `  (both default windows; noise between them ${noiseMs} ms)`,
      fmt('default', summary.default),
      fmt('defaultAgain', summary.defaultAgain),
      ...others.map(([id, row]) => fmt(id, row)),
      `pacing: shortest frames ≈ ${pacing.vsyncMs} ms; of ${pacing.total} frames ${pacing.oneVsync} took 1×, ${pacing.twoVsyncs} 2×, ${pacing.threeVsyncs} 3×, ${pacing.more} more.`,
      `columns (ms): loop = game loop; rAF = whole frame callback (loop + input/pre/post-game work); browser = style/layout/paint after it; idle = frame − rAF − browser (GPU, vsync or a frame-rate cap).`,
      `${rounds} rounds × ${framesPerWindow} frames per variant, interleaved after ${settleFrames} settle frames.`,
      navigator.userAgent,
    ].join('\n');
    return lastReport;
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
  function showReport(text) {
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
    box.replaceChildren(document.createTextNode('Base cost A/B done'), area, copy, close);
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
    return true;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installButton, { once: true });
  else installButton();

  window.DevCompanion?.registerCommand?.('base-cost-ab', options => run(options).then(() => ({ report: lastReport, text: lastText })));

  window.BaseCostAB = Object.freeze({
    run,
    runFromMenu,
    isRunning: () => running,
    progress: () => progress,
    lastReport: () => lastReport,
    lastText: () => lastText,
  });
})();
