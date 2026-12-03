// Early debug bootstrap: installed before game code so startup crashes are captured.
(function () {
  'use strict';

  // Seasonal vegetation must patch THREE's texture/material constructors before
  // terrain and foliage assets start loading. Keep it parser-synchronous.
  (function loadSeasonalVegetationTintEarly() {
    const src = 'js/seasonal-vegetation-tint.js?v=20261201coldmuckGround2';
    if (window.SeasonalVegetationTint || document.querySelector('script[data-seasonal-vegetation-tint]')) return;
    if (document.readyState === 'loading') {
      document.write(`<script src="${src}" data-seasonal-vegetation-tint="1"><\/script>`);
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.dataset.seasonalVegetationTint = '1';
    document.head.appendChild(script);
  })();

  // Cloud Forest boundary options must arm their WildernessMapGenerator guard
  // before wilderness-map-generator.js and border-terrain.js execute. Because
  // debug.js is parser-loaded near the top of index.html, document.write keeps
  // this small compatibility hook synchronous without changing the large HTML
  // boot manifest. Outside initial parsing, fall back to a normal script tag.
  (function loadCloudForestSceneryOptionsEarly() {
    const src = 'js/cloud-forest-scenery-options.js?v=20261119h61cea9e';
    if (window.CloudForestSceneryOptions || document.querySelector('script[data-cloud-forest-scenery-options]')) return;
    if (document.readyState === 'loading') {
      document.write(`<script src="${src}" data-cloud-forest-scenery-options="1"><\/script>`);
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.dataset.cloudForestSceneryOptions = '1';
    document.head.appendChild(script);
  })();

  // The Cloud Forest tree batcher must load before cloud-forest-fog.js so it
  // can wrap that module's init() and capture the existing player/scene deps.
  // Keep this parser-synchronous for the same reason as the scenery guard above.
  (function loadCloudForestTreeBatcherEarly() {
    const src = 'js/cloud-forest-tree-batcher.js?v=20261119shortCorridor1';
    if (window.CloudForestTreeBatcher || document.querySelector('script[data-cloud-forest-tree-batcher]')) return;
    if (document.readyState === 'loading') {
      document.write(`<script src="${src}" data-cloud-forest-tree-batcher="1"><\/script>`);
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.dataset.cloudForestTreeBatcher = '1';
    document.head.appendChild(script);
  })();

  const DEBUG_PREFS_KEY = 'hobunji_debug_categories_v1';
  const DEBUG_CATEGORIES = Object.freeze(['general','render','assets','world','foliage','wildlife','chunks','combat','interaction','items','ui','audio','storage']);

  function readPrefs() {
    const defaults = Object.fromEntries(DEBUG_CATEGORIES.map(category => [category, true]));
    try {
      const raw = window.localStorage?.getItem(DEBUG_PREFS_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed) return { master: true, categories: defaults };
      for (const category of DEBUG_CATEGORIES) {
        if (typeof parsed?.categories?.[category] === 'boolean') defaults[category] = parsed.categories[category];
      }
      return { master: parsed.master !== false, categories: defaults };
    } catch (_) {
      return { master: true, categories: defaults };
    }
  }

  let debugPrefs = readPrefs();
  function savePrefs() {
    try { window.localStorage?.setItem(DEBUG_PREFS_KEY, JSON.stringify(debugPrefs)); } catch (_) {}
  }

  function inferCategory(message, level = 'info') {
    const lvl = String(level || 'info').toLowerCase();
    const msg = String(message || '').toLowerCase();
    if (['audio','bgm','cue','bgs'].includes(lvl) || /\b(audio|music|bgm|bgs|sfx|sound)\b/.test(msg)) return 'audio';
    if (/\b(wilderness-chunks?|chunk streamer|chunk residency|loaded chunk|unloaded chunk)\b/.test(msg)) return 'chunks';
    if (/\b(wildlife|creature|animal|den-mother|nestmother|gar-wolf|grehlr|drenkirra|bandit camp)\b/.test(msg)) return 'wildlife';
    if (/\b(interaction|interactible|raycast|action prompt|corpse loot|nest interaction)\b/.test(msg)) return 'interaction';
    if (/\b(item|inventory|held-item|item-icon|loot|reagent|potion)\b/.test(msg)) return 'items';
    if (/\b(tree|shadewood|crowned pine|foliage|grass|bush|plant|forest|crop)\b/.test(msg)) return 'foliage';
    if (/\b(combat|attack|damage|weapon|bandit|bounty|enemy|footing|stamina)\b/.test(msg)) return 'combat';
    if (/\b(render|renderer|shader|mesh|geometry|triangle|texture|three|webgl|outline|draw call)\b/.test(msg)) return 'render';
    if (/\b(asset|gltf|glb|model|loader|load failed|recipe)\b/.test(msg)) return 'assets';
    if (/\b(map|zone|terrain|plateau|path|road|river|scenery|schedule|wilderness|town|farm)\b/.test(msg)) return 'world';
    if (/\b(ui|hud|panel|menu|inventory|popup|dialog|tooltip|button)\b/.test(msg)) return 'ui';
    if (/\b(save|localstorage|database|db|storage)\b/.test(msg)) return 'storage';
    return 'general';
  }

  function categoryEnabled(category) {
    const cat = DEBUG_CATEGORIES.includes(category) ? category : 'general';
    return debugPrefs.master !== false && debugPrefs.categories[cat] !== false;
  }

  function isAlwaysVisibleErrorLevel(level) {
    return ['error', 'promise'].includes(String(level || '').toLowerCase());
  }

  const DEBUG_LOG_LIMIT_PER_SEVERITY = 200; // Retention budget for each independent FIFO.
  const debugLogQueues = new WeakMap(); // Per-array queue state; Clear can replace the public array safely.

  function debugLogSeverity(level) {
    if (isAlwaysVisibleErrorLevel(level)) return 'error';
    if (String(level || '').toLowerCase() === 'warn') return 'warn';
    return 'ordinary';
  }

  function appendDebugLogEntry(log, entry) {
    let queues = debugLogQueues.get(log); // Used to evict only entries from the incoming severity.
    if (!queues || queues.length !== log.length) {
      // Rebuild after a legacy caller clears or replaces the public log array.
      queues = { ordinary: [], warn: [], error: [], length: log.length };
      for (const existing of log) queues[debugLogSeverity(existing.lvl)].push(existing);
      for (const key of ['ordinary', 'warn', 'error']) {
        while (queues[key].length > DEBUG_LOG_LIMIT_PER_SEVERITY) {
          log.splice(log.indexOf(queues[key].shift()), 1);
        }
      }
      debugLogQueues.set(log, queues);
    }
    const queue = queues[debugLogSeverity(entry.lvl)]; // FIFO for this severity only.
    if (queue.length >= DEBUG_LOG_LIMIT_PER_SEVERITY) {
      log.splice(log.indexOf(queue.shift()), 1);
    }
    queue.push(entry);
    log.push(entry); // The shared chronological array still drives rendering and Copy.
    queues.length = log.length;
  }

  window.__farmDebugLog = window.__farmDebugLog || [];
  window.__farmLog = function farmLog(message, level, category) {
    const lvl = level || 'info';
    const cat = DEBUG_CATEGORIES.includes(category) ? category : inferCategory(message, lvl);
    // Gate ordinary diagnostics before retaining strings or rebuilding the debug DOM.
    // Real runtime errors and unhandled promise rejections always survive category/master suppression.
    if (!isAlwaysVisibleErrorLevel(lvl) && !categoryEnabled(cat)) return false;
    const stamp = new Date().toLocaleTimeString();
    appendDebugLogEntry(window.__farmDebugLog, { t: stamp, lvl, cat, msg: String(message) });
    _renderDebugPanel();
    return true;
  };

  // ── Cache audit registry ───────────────────────────────────────────
  // A one-line opt-in registry: any module with a long-lived Map/Set it
  // wants visibility into calls HobunjiCacheAudit.register('name', () =>
  // theMap.size) once, near the cache's own declaration. Exists so a leak
  // shaped like the farm-animal genotype-texture one (a cache quietly
  // growing forever because nothing ever evicted it) can be spotted
  // empirically — by snapshotting every registered cache's current size —
  // instead of only by reading through every module by hand looking for
  // the next one. js/performance-debug.js's low-FPS watcher uses this to
  // auto-capture a snapshot the moment the game gets close to unplayable.
  const _cacheRegistry = new Map(); // name -> () => number
  window.HobunjiCacheAudit = {
    register(name, sizeFn) {
      if (typeof name !== 'string' || typeof sizeFn !== 'function') return;
      _cacheRegistry.set(name, sizeFn);
    },
    unregister(name) { _cacheRegistry.delete(name); },
    snapshot() {
      const caches = [];
      for (const [name, sizeFn] of _cacheRegistry) {
        let size;
        try { size = sizeFn(); } catch (_) { size = null; }
        caches.push({ name, size });
      }
      caches.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
      let localStorageBytes = null;
      try {
        let bytes = 0;
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          bytes += k.length + (localStorage.getItem(k) || '').length;
        }
        localStorageBytes = bytes * 2; // UTF-16 code units
      } catch (_) {}
      const calendar = window.CalendarSystem?.timeDebugSnapshot?.() || null; // Captures the exact civil clock beside performance data so day/night samples can be compared after the fact.
      const hour = Number(window.CalendarSystem?.getHour?.()); // Used by the fallback day/night label when Music has not exposed its canonical night predicate yet.
      const musicNight = window.Music?.isNightTime?.(); // Canonical soundtrack/night-state result used when available.
      const isNight = typeof musicNight === 'boolean' ? musicNight : (Number.isFinite(hour) ? (hour < 6 || hour >= 18) : null); // Human-readable phase for pasted snapshots.
      const harlyao = window.HarlyaoNightMarch?.debugSnapshot?.() || null; // Route/chunk/member state distinguishes an ordinary night from a live or cached ghost march.
      const performanceSnapshot = window.PerfProfiler?.snapshot?.() || null; // Opt-in profiler timings are copied only when a snapshot is requested, never from the frame hot path.
      return {
        takenAt: new Date().toISOString(),
        context: {
          area: window.GridTileAccessors?.getCurrentArea?.() || null,
          hour: Number.isFinite(hour) ? hour : null,
          phase: isNight == null ? 'unknown' : (isNight ? 'night' : 'day'),
          harlyaoScheduled: !!harlyao?.scheduled,
          harlyaoVisible: !!harlyao?.visible,
          harlyaoCachedMembers: Number(harlyao?.membersCached) || 0,
        },
        gpu: window.PerfProfiler?.getLiveGpuInfo?.() || null,
        performance: performanceSnapshot,
        calendar,
        harlyao,
        harlyaoRenderComplexity: window.HarlyaoNightMarch?.visualComplexitySnapshot?.() || null,
        heldOverlay: window.HeldObjectRenderOrder?.snapshot?.() || null,
        outlineRender: window.OutlineRenderPerformance?.snapshot?.() || null,
        wildernessLod: window.WildernessSimulationLOD?.snapshot?.() || null,
        mobileRendering: window.MobileRenderBudget?.snapshot?.() || null,
        localStorageBytes,
        caches,
      };
    },
    print() {
      const snap = this.snapshot();
      console.log(`[cache-audit] ${snap.takenAt}`);
      if (snap.gpu) console.log(`  GPU live refs: geometries=${snap.gpu.geometries} textures=${snap.gpu.textures} drawCalls=${snap.gpu.calls} triangles=${snap.gpu.triangles}`);
      if (snap.localStorageBytes != null) console.log(`  localStorage ~${(snap.localStorageBytes / 1024).toFixed(1)} KB`);
      if (console.table) console.table(snap.caches); else console.log(snap.caches);
      return snap;
    },
  };

  window.__debugLogFilter = window.__debugLogFilter || 'all';
  const AUDIO_LEVELS = { audio: true, bgm: true, cue: true, bgs: true };
  const NAMED_LEVELS = { audio: true, bgm: true, cue: true, bgs: true, error: true, warn: true, info: true };
  function _isScheduleEntry(e) { return e.msg.startsWith('[schedule]'); }
  function _matchesDebugFilter(e, filter) {
    switch (filter) {
      case 'all':      return true;
      case 'schedule': return _isScheduleEntry(e);
      case 'audio':    return !!AUDIO_LEVELS[e.lvl];
      case 'warn':
      case 'info':     return e.lvl === filter && !_isScheduleEntry(e);
      case 'error':    return e.lvl === 'error';
      case 'other':    return !NAMED_LEVELS[e.lvl];
      default:         return filter.startsWith('cat:') ? e.cat === filter.slice(4) : true;
    }
  }

  function _escapeDebugHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function _weavingRenderDiagnosticsLines() {
    let snapshot = null;
    try { snapshot = window.__clothingWeavingDebug?.() || null; }
    catch (error) { return [`Weaving diagnostics failed: ${error?.message || error}`]; }
    if (!snapshot) return ['Weaving diagnostics: module not ready.'];
    const p = snapshot.portraitPatterns || {};
    const equipped = Array.isArray(snapshot.equipped) && snapshot.equipped.length
      ? snapshot.equipped.map(item => `${item.slot || '?'}:${item.article || item.uid || '?'} woven=${item.woven ? 'yes' : 'no'}`).join(' | ')
      : '(none)';
    return [
      '=== Weaving / player portrait ===',
      `ready: equipment=${snapshot.equipmentReady ? 'yes' : 'no'} portraitHooks=${snapshot.portraitHooksInstalled ? 'yes' : 'no'}`,
      `session: readyEvents=${p.sessionReadyEvents || 0} refreshAttempts=${p.sessionRefreshAttempts || 0} refreshes=${p.sessionRefreshes || 0} gearPrepare=${p.gearPreparePasses || 0}`,
      `render: scopes=${p.renderScopes || 0} patternedTints=${p.patternedTintCalls || 0} compatibilityTints=${p.compatibilityTintCalls || 0} serialized=${p.serializedRenders || 0}`,
      `cache: hits=${p.cacheHits || 0} misses=${p.cacheMisses || 0} retryRenders=${p.retryRenders || 0} size=${p.cacheSize || 0} pending=${p.pending || 0}`,
      `hooks: repairAttempts=${p.hookRepairAttempts || 0} repairs=${p.hookRepairs || 0} gateReaders=${p.gateReaders || 0} writer=${p.gateWriterActive ? 'yes' : 'no'} waitingWriters=${p.gateWaitingWriters || 0}`,
      `equipped: ${equipped}`,
      (() => {
        const a = window.__playerAvatarRefreshDebug?.();
        return a
          ? `playerCommit: started=${a.started || 0} committed=${a.committed || 0} superseded=${a.superseded || 0} gen=${a.lastGeneration || 0}/${a.currentGeneration || 0} wovenDescriptors=${a.profileWovenDescriptors || 0} patternedDelta=${a.lastPatternedTintDelta || 0} scopesDelta=${a.lastRenderScopeDelta || 0} textureVariant=${a.textureHasVariantCanvas ? 'yes' : 'NO'}`
          : 'playerCommit: unavailable';
      })(),
    ];
  }

  function _weavingRenderDiagnosticsHtml() {
    const lines = _weavingRenderDiagnosticsLines();
    return lines.map((line, index) => `<span style="color:${index === 0 ? '#a3e635' : '#d1d5db'}">${_escapeDebugHtml(line)}</span>`).join('\n');
  }

  function _renderDebugPanel() {
    const panel = document.getElementById('debugLog');
    if (!panel) return;
    // debugLog() fires continuously during normal play (audio waits, NPC
    // schedule fallbacks, etc.), not just while a developer has the Debug
    // tab open. Rebuilding this innerHTML from the retained entries on every
    // one of those calls — and the DOM mutation that rebuild causes — was
    // showing up as a steady background cost even with the menu fully
    // closed. Skip the rebuild while the tab isn't visible; switchMenuPanel
    // already calls this explicitly the moment the Debug tab becomes
    // active, so nothing is lost, just deferred until it's actually shown.
    const debugPane = document.getElementById('mpDebug');
    if (!document.getElementById('menuPanel')?.classList.contains('open') || !debugPane?.classList.contains('active')) {
      return;
    }
    const COLOR = { error: '#f87171', warn: '#fb923c', promise: '#c084fc', info: '#d1d5db', fish: '#60a5fa', audio: '#ff66cc', bgm: '#4ade80', cue: '#4ade80', bgs: '#fada5e', wildlife: '#22d3ee' };
    const stuckToBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 16;
    const prevScrollTop = panel.scrollTop;
    const filter = window.__debugLogFilter || 'all';
    const logHtml = window.__farmDebugLog
      .filter(e => isAlwaysVisibleErrorLevel(e.lvl) || categoryEnabled(e.cat || inferCategory(e.msg, e.lvl)))
      .filter(e => _matchesDebugFilter(e, filter))
      .map(e => {
        const c = COLOR[e.lvl] || COLOR.info;
        const safe = e.msg.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
          .replace(/fallback/gi, m => `<span style="color:#f87171;font-weight:bold">${m}</span>`);
        return `<span style="color:#6b7280">[${e.t}]</span> <span style="color:#64748b">[${e.cat || 'general'}]</span> <span style="color:${c}">${safe}</span>`;
      }).join('\n');
    const weavingDiagnostics = categoryEnabled('render') && (filter === 'all' || filter === 'cat:render')
      ? _weavingRenderDiagnosticsHtml()
      : '';
    panel.innerHTML = weavingDiagnostics
      ? `${weavingDiagnostics}${logHtml ? '\n\n' : ''}${logHtml}`
      : logHtml;
    panel.scrollTop = stuckToBottom ? panel.scrollHeight : prevScrollTop;
  }

  window._renderDebugPanel = _renderDebugPanel;
  window.__debugLogMatchesFilter = _matchesDebugFilter;
  window.__weavingRenderDiagnosticsText = () => _weavingRenderDiagnosticsLines().join('\n'); // Shared with Copy so mobile reports include the synthetic Rendering snapshot, not only raw log entries.
  window.DebugCategories = Object.freeze({
    categories: DEBUG_CATEGORIES,
    infer: inferCategory,
    isEnabled: categoryEnabled,
    getState: () => ({ master: debugPrefs.master, categories: { ...debugPrefs.categories } }),
    setMaster(enabled) {
      debugPrefs.master = !!enabled;
      savePrefs();
      _renderDebugPanel();
    },
    setEnabled(category, enabled) {
      if (!DEBUG_CATEGORIES.includes(category)) return false;
      debugPrefs.categories[category] = !!enabled;
      savePrefs();
      _renderDebugPanel();
      return true;
    },
    enableAll() {
      debugPrefs.master = true;
      for (const category of DEBUG_CATEGORIES) debugPrefs.categories[category] = true;
      savePrefs();
      _renderDebugPanel();
    },
    disableAll() {
      for (const category of DEBUG_CATEGORIES) debugPrefs.categories[category] = false;
      savePrefs();
      _renderDebugPanel();
    }
  });

  const TOOL_METAL_DEBUG_KEY = 'toolMetalRecolorDebug';
  function _toolMetalDebugEnabled() {
    if (window.ToolMetalRecolorDebug === true) return true;
    try { return window.localStorage?.getItem(TOOL_METAL_DEBUG_KEY) === '1'; }
    catch { return false; }
  }

  function _setToolMetalDebugEnabled(enabled) {
    const on = !!enabled;
    window.ToolMetalRecolorDebug = on;
    try { window.localStorage?.setItem(TOOL_METAL_DEBUG_KEY, on ? '1' : '0'); } catch {}
    const btn = document.getElementById('debugVerdigrisBtn');
    if (btn) _renderToolMetalDebugButton(btn);
    if (on) {
      window.ToolMetalRecolor?.clearCache?.();
      const requested = window.MetalCraftShop?.refreshAllMetalToolWorldTextures?.('debug-toggle') || 0;
      window.__farmLog(`[MetalToolBridge] debug toggle requested ${requested} owned metal tool texture refresh(es).`, 'info', 'assets');
    }
    window.__farmLog(`Tool verdigris diagnostics ${on ? 'enabled' : 'disabled'}.`, 'info', 'assets');
  }

  function _renderToolMetalDebugButton(btn) {
    const on = _toolMetalDebugEnabled();
    btn.textContent = `Verdigris logs: ${on ? 'On' : 'Off'}`;
    btn.setAttribute('aria-pressed', String(on));
    btn.style.fontSize = '11px';
    btn.style.padding = '3px 10px';
    btn.style.borderRadius = '6px';
    btn.style.cursor = 'pointer';
    btn.style.background = on ? 'rgba(52,211,153,.18)' : 'rgba(255,255,255,.08)';
    btn.style.border = on ? '1px solid rgba(52,211,153,.45)' : '1px solid rgba(255,255,255,.2)';
    btn.style.color = on ? '#34d399' : '#d1d5db';
  }

  function _installToolMetalDebugToggle() {
    if (document.getElementById('debugVerdigrisBtn')) return;
    const anchor = document.getElementById('debugProbeArmBtn');
    const controls = anchor?.parentElement;
    if (!controls) return;
    const btn = document.createElement('button');
    btn.id = 'debugVerdigrisBtn';
    btn.type = 'button';
    btn.title = 'Toggle detailed tool recolor / mastery verdigris diagnostics. This setting persists across reloads.';
    _renderToolMetalDebugButton(btn);
    btn.addEventListener('click', () => _setToolMetalDebugEnabled(!_toolMetalDebugEnabled()));
    controls.insertBefore(btn, anchor);
  }

  function _syncCloudForestDevTuningVisibility() {
    const devModeToggle = document.getElementById('settingDevMode'); // Authoritative Dev Mode checkbox used to gate the Cloud Forest tuning panel.
    const tuningPanel = document.getElementById('cloudForestDevTuning'); // Injected by performance-debug.js and hidden outside Dev Mode.
    if (!devModeToggle || !tuningPanel) return;
    const devModeEnabled = !!devModeToggle.checked;
    tuningPanel.style.display = devModeEnabled ? '' : 'none';
    if (!devModeEnabled) {
      // Do not leave an invisible performance override active after Dev Mode is disabled.
      const resetButton = [...tuningPanel.querySelectorAll('button')]
        .find(button => button.textContent?.trim() === 'Reset authored values');
      resetButton?.click();
    }
  }

  function _installCloudForestDevModeGate() {
    const devModeToggle = document.getElementById('settingDevMode');
    if (!devModeToggle) return;
    if (!devModeToggle.dataset.cloudForestTuningBound) {
      devModeToggle.dataset.cloudForestTuningBound = '1';
      devModeToggle.addEventListener('change', _syncCloudForestDevTuningVisibility);
    }
    _syncCloudForestDevTuningVisibility();
  }

  function _loadPerformanceDebug() {
    if (window.PerfProfiler || document.querySelector('script[data-hobunji-performance-debug]')) {
      _installCloudForestDevModeGate();
      return;
    }
    const script = document.createElement('script');
    script.src = 'js/performance-debug.js?v=20261203step2Profiler1';
    script.async = true;
    script.dataset.hobunjiPerformanceDebug = '1';
    script.onload = _installCloudForestDevModeGate;
    script.onerror = () => window.__farmLog('Performance diagnostics module failed to load.', 'warn', 'assets');
    document.head.appendChild(script);
  }

  function installDebugUI() {
    _installToolMetalDebugToggle();
    _loadPerformanceDebug();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installDebugUI, { once: true });
  else installDebugUI();

  window.setToolMetalRecolorDebug = _setToolMetalDebugEnabled;
  window.addEventListener('error', function (event) {
    window.__farmLog(`${event.message} @ ${event.filename || 'inline'}:${event.lineno || '?'}:${event.colno || '?'}`, 'error', 'general');
  });
  window.addEventListener('unhandledrejection', function (event) {
    window.__farmLog(event.reason && event.reason.stack ? event.reason.stack : String(event.reason), 'promise', 'general');
  });
  window.__farmLog('early debug hooks installed', 'info', 'general');
})();