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
//   What the world is built from (hidden for the whole frame by a render scope
//   that runs before every batcher, so merged copies, outlines and replays of
//   those objects go too; gameplay never sees it):
//   playerHidden / enemiesHidden / animalsHidden
//                    characters of that kind (js/character-visuals.js)
//   plantsHidden     trees, wilderness vegetation chunks, the dense forest
//                    wall, berry bushes and forage plants
//   cliffsHidden     mesa / plateau tiers and their render batches
//   buildingsHidden  houses, tents, cliff cave doors
//   propsHidden      furniture, stumps and logs, landmarks, totems
// Every window also records the frame's draws and triangles, so a saving reads
// as "this many ms for this many draws" on the device.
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

  // Construction categories. One render scope (order 50) hides the active
  // variant's objects before farm-tile (100), zone-prop (200) and dense-forest
  // (270) batching, which all skip hidden sources, and restores them last.
  const hideState = { targets: null };
  let hideScopeInstalled = false;
  function installHideScope(pipeline) {
    if (hideScopeInstalled) return true;
    if (typeof pipeline?.registerRenderScope !== 'function') return false;
    pipeline.registerRenderScope({
      id: 'base-cost-ab-hide', owner: 'base-cost-ab.js', order: 50,
      suspend: () => {
        const targets = hideState.targets;
        if (!targets || !targets.length) return null;
        const was = new Array(targets.length);
        for (let i = 0; i < targets.length; i++) { was[i] = targets[i].visible; targets[i].visible = false; }
        return () => { for (let i = 0; i < targets.length; i++) targets[i].visible = was[i]; };
      },
    });
    hideScopeInstalled = true;
    return true;
  }
  function hideCategory(id, collect) {
    return {
      id,
      apply() { const targets = collect(); hideState.targets = targets; return targets.length; }, // Collected once per window.
      undo() { hideState.targets = null; },
    };
  }
  const activeScene = () => window.GridTileAccessors?.getActiveScene?.() || null;
  const topLevel = predicate => () => (activeScene()?.children || []).filter(child => predicate(child, child.userData || {}, child.name || ''));
  const characterRoots = kinds => () => {
    const roots = new Set();
    const area = window.GridTileAccessors?.getCurrentArea?.();
    window.CharacterVisuals?.forEachCharacter?.(area, (_kind, root) => { if (root?.isObject3D && root !== activeScene()) roots.add(root); }, kinds);
    return [...roots];
  };
  const isTree = d => d.trunkBaseLocal !== undefined || d.canopyLocal !== undefined; // Procedural town/farm trees (trunk + canopy).
  const CATEGORY_TESTS = {
    plants: (_o, d) => d.wildernessChunk === true || d.denseForestWall === true || isTree(d) || d.berryKey !== undefined || d.reagentKey !== undefined,
    cliffs: (_o, _d, name) => /plateau_mesa|mesa_render_ba/.test(name),
    buildings: (_o, d, name) => (d.hobunjiStaticBatchGroup === true && name !== 'npc_farm_plots') || d.projectileCoverKind !== undefined || d.banditTent === true || name.startsWith('puzzle-cave-cliff-door'),
    props: (_o, d, name) => d.authoredFurnitureKey !== undefined || d.wildernessFoliageFurniture === true || d.wildernessLandmarkScenery === true || name === 'rootTotemWorldVisuals',
  };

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
    if (installHideScope(pipeline)) {
      const K = window.CharacterVisuals?.KINDS;
      const candidates = [];
      if (K) candidates.push(
        hideCategory('playerHidden', characterRoots([K.PLAYER])),
        hideCategory('enemiesHidden', characterRoots([K.ENEMY])),
        hideCategory('animalsHidden', characterRoots([K.CREATURE, K.COMPANION, K.MOUNT, K.SHOULDER_PET, K.FARM_ANIMAL, K.CORPSE])),
      );
      for (const [key, test] of Object.entries(CATEGORY_TESTS)) candidates.push(hideCategory(key + 'Hidden', topLevel(test)));
      for (const variant of candidates) {
        const probe = variant.apply(); variant.undo(); // Only offer a category this area actually has.
        if (probe > 0) variants.push(variant);
      }
      state.restore.push(() => { hideState.targets = null; });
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
      finally {
        if (current) {
          current.render.push(performance.now() - start);
          const totals = pipeline.frameDraws?.();
          if (totals) { current.draws.push(totals.draws); current.triangles.push(totals.triangles); }
        }
      }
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
    const emptySink = () => ({ intervals: [], render: [], driver: [], raf: [], after: [], draws: [], triangles: [], hidden: null });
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
        draws: data.draws.length ? Math.round(mean(data.draws)) : null,
        triangles: data.triangles.length ? Math.round(mean(data.triangles)) : null,
        hiddenObjects: data.hidden,
      };
    };
    const summary = Object.fromEntries(Object.entries(results).map(([id, data]) => [id, summarize(data)]));
    const pooled = emptySink(); // Baseline: both default windows of every round.
    for (const id of ['default', 'defaultAgain']) for (const key of ['intervals', 'render', 'driver', 'raf', 'after', 'draws', 'triangles']) pooled[key].push(...(results[id]?.[key] || []));
    const base = summarize(pooled);
    const noiseMs = round1(Math.abs((summary.default?.trimFrameMs || 0) - (summary.defaultAgain?.trimFrameMs || 0)));
    for (const [id, row] of Object.entries(summary)) {
      if (id === 'default' || id === 'defaultAgain') continue;
      row.savesMs = round1(base.trimFrameMs - row.trimFrameMs); // Compared on the trimmed mean; see noiseMs for what counts as real.
      row.savesPct = Math.round((base.trimFrameMs - row.trimFrameMs) / Math.max(0.001, base.trimFrameMs) * 100);
      row.significant = Math.abs(row.savesMs) > noiseMs;
      if (base.draws != null && row.draws != null) row.drawsRemoved = base.draws - row.draws;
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
      playerHidden: 'player body not drawn',
      enemiesHidden: 'enemy bodies not drawn',
      animalsHidden: 'animals (wild, companions, pets, farm) not drawn',
      plantsHidden: 'trees, vegetation chunks, forest wall, bushes not drawn',
      cliffsHidden: 'cliffs / mesa tiers not drawn',
      buildingsHidden: 'houses, tents, cave doors not drawn',
      propsHidden: 'furniture, stumps, logs, landmarks, totems not drawn',
    };
    const ms = value => value == null ? '-' : String(value);
    const fmt = (id, row) => `${id.padEnd(15)} ${String(row.fps).padStart(5)} fps  frame ${row.frameMs} (trim ${row.trimFrameMs}, med ${row.medianFrameMs}, p90 ${row.p90FrameMs}, p95 ${row.p95FrameMs})`
      + `  loop ${ms(row.driverMs)}  rAF ${ms(row.rafMs)}  browser ${ms(row.browserMs)}  idle ${ms(row.idleMs)}  render ${ms(row.renderMs)}`
      + `${row.draws != null ? `  draws ${row.draws} tris ${row.triangles}` : ''}`
      + `${row.savesMs != null ? `  → saves ${row.savesMs} ms (${row.savesPct}%)${row.significant ? '' : ' ~noise'}` : ''}`
      + `${row.drawsRemoved ? ` for ${row.drawsRemoved} draws` : ''}`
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
    showStatus('Base cost A/B: stand still and leave the controls alone (a few minutes)…');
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
    button.title = 'Turns off one part of the frame at a time (drawing, outlines, held-item redraw, NPCs, animals, plants, cliffs, buildings, props, grass, ground, sky...) and reports what each costs on this device';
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
