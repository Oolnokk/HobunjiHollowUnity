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
// drift hits every variant equally. For each it reports fps, frame time, the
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

  async function run(options = {}) {
    if (running) throw new Error('Base cost A/B already running.');
    const pipeline = window.WorldRenderPipeline;
    if (!pipeline?.renderFrame || !window.RenderHooks?.register) throw new Error('WorldRenderPipeline / RenderHooks not loaded.');
    const rounds = Math.max(1, Math.min(6, Number(options.rounds) || 2));
    const framesPerWindow = Math.max(15, Math.min(300, Number(options.framesPerWindow) || 40));
    const warmupFrames = 15; // Resolution and outline switches reallocate targets; keep that hitch out of the window.
    running = true;
    const state = { skipRender: false, restore: [] };
    const originalRenderFrame = pipeline.renderFrame;
    let current = null; // { render: [], driver: [] } of the window being measured.
    pipeline.renderFrame = function baseCostRenderFrame(now) {
      if (state.skipRender) return undefined;
      const start = performance.now();
      try { return originalRenderFrame.call(this, now); }
      finally { current?.render.push(performance.now() - start); }
    };
    // The scheduler allows one timing observer; the Pixel Probe's performance
    // window may hold it, in which case driver time is simply not reported.
    const releaseObserver = window.RuntimeFrameScheduler?.registerTimingObserver?.({
      driver: ms => { current?.driver.push(ms); },
    }) || null;
    const variants = buildVariants(state);
    const wanted = Array.isArray(options.variants) ? options.variants : null;
    const active = variants.filter(v => v.id === 'default' || !wanted || wanted.includes(v.id));
    const results = Object.fromEntries(active.map(v => [v.id, { intervals: [], render: [], driver: [], hidden: null }]));
    const area = window.__hobunjiFurnitureDebug?.currentArea?.() || null;
    try {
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
            for (let i = 0; i < warmupFrames; i++) await nextFrame();
            const sink = { render: [], driver: [] };
            current = sink;
            let previous = await nextFrame();
            for (let i = 0; i < framesPerWindow; i++) {
              const now = await nextFrame();
              results[variant.id].intervals.push(now - previous);
              previous = now;
            }
            current = null;
            results[variant.id].render.push(...sink.render);
            results[variant.id].driver.push(...sink.driver);
          } finally {
            current = null;
            variant.undo();
          }
        }
      }
    } finally {
      current = null;
      progress = null;
      releaseObserver?.();
      pipeline.renderFrame = originalRenderFrame;
      for (const restore of state.restore) { try { restore(); } catch (_) {} }
      running = false;
    }

    const summary = Object.fromEntries(Object.entries(results).map(([id, data]) => {
      const avg = mean(data.intervals);
      return [id, {
        fps: round1(1000 / Math.max(0.001, avg)),
        frameMs: round1(avg),
        p90FrameMs: round1(percentile(data.intervals, 0.9)),
        driverMs: data.driver.length ? round1(mean(data.driver)) : null,
        renderMs: data.render.length ? round1(mean(data.render)) : null,
        hiddenObjects: data.hidden,
      }];
    }));
    const base = summary.default;
    for (const [id, row] of Object.entries(summary)) {
      if (id === 'default') continue;
      row.savesMs = round1(base.frameMs - row.frameMs);
      row.savesPct = Math.round((base.frameMs - row.frameMs) / Math.max(0.001, base.frameMs) * 100);
    }
    const renderer = window.__hobunjiGameRenderer;
    lastReport = {
      at: new Date().toISOString(),
      area,
      renderer: renderer?.isWebGPURenderer ? 'webgpu' : 'webgl',
      devicePixelRatio: window.devicePixelRatio,
      rounds,
      framesPerWindow,
      variants: summary,
    };
    const describe = {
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
    const fmt = (id, row) => `${id.padEnd(15)} ${String(row.fps).padStart(5)} fps  frame ${row.frameMs} ms (p90 ${row.p90FrameMs})`
      + `${row.driverMs != null ? `  game loop ${row.driverMs}` : ''}${row.renderMs != null ? `  render ${row.renderMs}` : ''}`
      + `${row.savesMs != null ? `  → saves ${row.savesMs} ms (${row.savesPct}%)` : ''}`
      + `${row.hiddenObjects != null ? `  [${row.hiddenObjects} objects]` : ''}${describe[id] ? `  ${describe[id]}` : ''}`;
    const others = Object.entries(summary).filter(([id]) => id !== 'default').sort((a, b) => b[1].savesMs - a[1].savesMs);
    lastText = [
      `Base cost A/B — ${lastReport.at} — area ${area} — ${lastReport.renderer} @ dpr ${round1(lastReport.devicePixelRatio)}`,
      fmt('default', base),
      ...others.map(([id, row]) => fmt(id, row)),
      `${rounds} rounds × ${framesPerWindow} frames per variant, interleaved. Frame minus game loop ≈ GPU/compositor/browser wait.`,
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
    showStatus('Base cost A/B: stand still and leave the controls alone (about a minute)…');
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
