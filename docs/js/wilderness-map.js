(() => {
  'use strict';

  // Wilderness fog-of-war (per-zone, bit-packed, world+year scoped),
  // discovered-locale tracking, map waypoints, and the full Map panel.
  // Extracted out of game.js
  // following the same window.<Namespace> + init(deps) pattern as its
  // sibling systems. _zoneLayouts/tothalWorldId/currentTothalYear stay
  // behind in game.js on purpose — all three are shared across many
  // wilderness/Tothal-Shift systems, not owned by the map alone — and come
  // in through deps, along with WMAP_ZONE_LABELS, which the Tasks panel
  // and BountyBoard also read.
  let deps = null;
  let _unsubscribeFogTile = null;
  function markFogDirty() { _fogDirty = true; } // Tile events only invalidate; reveal remains in the map tick.
  function init(injectedDeps) {
    deps = injectedDeps;
    window.WildernessLandmarkScenery?.init?.(injectedDeps); // Year-round scene scenery and mobile diagnostics share this map lifecycle.
    window.FestivalBlossomHunt?.init?.(injectedDeps); // Share real zone layouts and tile transitions with the independent seasonal hunt.
    _unsubscribeFogTile?.();
    _unsubscribeFogTile = window.PlayerTileEvents?.subscribe?.(markFogDirty) || null; // Tile/area change is the only time fog reveal and locale discovery can gain anything.
    _fogDirty = true;
    _lastFogRevealTile = null; // A new runtime binding cannot inherit the previous reveal frontier.
    _fogCheckedAt = -Infinity; // Reinitialization must revalidate the active scene and fog immediately.
    _discoveredLocalesCache.revision = undefined; _discoveredLocalesCache.metaRevision = undefined; // New save binding forces a fresh metadata read.
    window.DevCompanion?.registerStateProvider?.('wildernessFogEncoding', () => ({ ..._fogEncodingWork })); // Copyable diagnostics without save reads.
    window.DevCompanion?.registerStateProvider?.('wildernessFogWork', () => ({ ..._fogWork })); // Cheap copyable mobile counters, without map/waypoint storage reads.
  }

  // ── Fixed locale landmarks (docs/tools/locale-editor/, docs/config/locales/) ──
  // Leaf & Pahu's House ("Little Swamp House" in TOTHAL_PRESERVED_TRANSITIONS,
  // game.js) has a fixed, non-relocating anchor -- a real building interior
  // is meant to be authored at that same fixed spot later, so its position
  // never changes and the wilderness map can just list it here as a
  // constant. Everything else -- the Researcher's Tent and the Great Fey
  // shrines -- gets stamped fresh into the regenerated wilderness by the
  // generator itself (see stampLocales in wilderness-map-generator.js):
  // their location genuinely reshuffles with the rest of the terrain on
  // every Tothal Shift, which is why the map only shows their *current*
  // position once you've found them before (or always, for the Tent -- see
  // its alwaysVisibleOnMap placement flag).
  const FIXED_LOCALE_LANDMARKS = [
    { localeId: 'locale_leaf_pahu_house', name: "Leaf & Pahu's House", category: 'dwelling', zoneId: 'map_eastern_mire', col: 34, row: 29 },
  ];

  // Bit-packed per-tile fog-of-war, one Uint8Array per zone (world+year+dims
  // scoped -- discarded and rebuilt fresh whenever the world, Tothal Shift,
  // or layout size changes). Discovered locales are separate and persist forever (see
  // below): fixed places retain discovery, while Shift-generated mysteries
  // require rediscovery after the terrain and its hidden sites are replaced.
  const FOG_REVEAL_RADIUS = 7; // tiles, Chebyshev-ish (circular) around the player
  const FOG_ROW_HALF_WIDTHS = Array.from({ length: FOG_REVEAL_RADIUS * 2 + 1 }, (_, i) =>
    Math.floor(Math.sqrt(FOG_REVEAL_RADIUS ** 2 - (i - FOG_REVEAL_RADIUS) ** 2))); // Exact horizontal spans of the original integer disk.
  const _fogWork = { passes: 0, full: 0, frontier: 0, tileChecks: 0, localeChecks: 0, localeMetadataReads: 0 }; // Cumulative mobile diagnostics for tile-triggered work.
  const _fogCache = new Map(); // zoneId -> { worldId, year, cols, rows, bits: Uint8Array }; guards against sharing fog across worlds.

  function _fogStorageKey(worldId, zoneId) { return `hobunji_zone_fog_v1_${worldId}_${zoneId}`; }

  const FOG_ENCODING_BLOCK = 192; // Multiple of three: concatenated base64 blocks match a single encoding exactly.
  const _fogEncodingWork = { saves: 0, blocksEncoded: 0, blocksReused: 0, bytesEncoded: 0 }; // Mobile operation counts, not wall time.
  function _bitsToBase64(bytes) {
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
    return btoa(String.fromCharCode.apply(null, bytes)); // Bounded to one small block; no per-byte string concatenation.
  }
  function _encodedFogBits(entry) {
    const bytes = entry.bits;
    let cache = entry.fogEncoding; // Belongs to this world/year/dimension-scoped bitset only.
    if (!cache || cache.bytes !== bytes) {
      const count = Math.ceil(bytes.length / FOG_ENCODING_BLOCK);
      cache = entry.fogEncoding = { bytes, blocks: new Array(count), dirty: new Uint8Array(count).fill(1) };
    }
    let encoded = 0, encodedBytes = 0; // Batch diagnostic totals instead of updating shared counters per block.
    for (let i = 0; i < cache.blocks.length; i++) {
      if (!cache.dirty[i]) continue;
      const start = i * FOG_ENCODING_BLOCK;
      const block = bytes.subarray(start, start + FOG_ENCODING_BLOCK);
      cache.blocks[i] = _bitsToBase64(block);
      cache.dirty[i] = 0;
      encoded++;
      encodedBytes += block.length;
    }
    _fogEncodingWork.saves++;
    _fogEncodingWork.blocksEncoded += encoded;
    _fogEncodingWork.blocksReused += cache.blocks.length - encoded;
    _fogEncodingWork.bytesEncoded += encodedBytes;
    return cache.blocks.join('');
  }
  function _base64ToBits(b64, minBytes) {
    const bin = atob(b64);
    const bytes = new Uint8Array(Math.max(bin.length, minBytes));
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function _loadZoneFog(zoneId) {
    const layout = deps._zoneLayouts.get(zoneId);
    if (!layout) return null;
    const year = deps.currentTothalYear();
    const worldId = deps.tothalWorldId() || 'default'; // World must be part of the in-memory cache key as well as the storage key.
    const cached = _fogCache.get(zoneId);
    if (cached && cached.worldId === worldId && cached.year === year && cached.cols === layout.cols && cached.rows === layout.rows) return cached;
    let entry = null;
    try {
      const raw = localStorage.getItem(_fogStorageKey(worldId, zoneId));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.year === year && parsed.cols === layout.cols && parsed.rows === layout.rows) {
          entry = { worldId, year, cols: parsed.cols, rows: parsed.rows, bits: _base64ToBits(parsed.bits, Math.ceil(parsed.cols * parsed.rows / 8)) };
        }
      }
    } catch {}
    if (!entry) entry = { worldId, year, cols: layout.cols, rows: layout.rows, bits: new Uint8Array(Math.ceil(layout.cols * layout.rows / 8)) };
    _fogCache.set(zoneId, entry);
    return entry;
  }

  function _saveZoneFog(zoneId) {
    const entry = _fogCache.get(zoneId);
    if (!entry) return;
    const worldId = deps.tothalWorldId() || 'default';
    if (entry.worldId !== worldId) return; // A stale cache entry must never be written under another world's storage key.
    try {
      localStorage.setItem(_fogStorageKey(worldId, zoneId), JSON.stringify({ year: entry.year, cols: entry.cols, rows: entry.rows, bits: _encodedFogBits(entry) }));
    } catch {}
  }

  function _fogIsRevealed(entry, c, r) {
    if (!entry || c < 0 || r < 0 || c >= entry.cols || r >= entry.rows) return false;
    const idx = r * entry.cols + c;
    return (entry.bits[idx >> 3] & (1 << (idx & 7))) !== 0;
  }
  function _fogReveal(entry, c, r) {
    if (c < 0 || r < 0 || c >= entry.cols || r >= entry.rows) return false;
    const idx = r * entry.cols + c;
    const byte = idx >> 3, bit = 1 << (idx & 7);
    if (entry.bits[byte] & bit) return false;
    entry.bits[byte] |= bit;
    if (entry.fogEncoding) entry.fogEncoding.dirty[Math.floor(byte / FOG_ENCODING_BLOCK)] = 1; // Only actual changes invalidate encoded blocks.
    return true;
  }

  // ── Discovered locales (world-scoped, persists across Tothal Shifts) ──
  let _localeCompassReads = 0, _localeCompassHits = 0; // Pixel Probe counters for compass discovery lookups.
  let _discoveredLocalesCache = { worldId: null, raw: null, locales: null, revision: undefined, metaRevision: undefined }; // Shares parsed discoveries between map, discovery writes and compass.

  function _loadDiscoveredLocales(forCompass = false, allowRevision = forCompass) {
    const worldId = deps.tothalWorldId(); // Scope every read to the active save world.
    if (!worldId) return {};
    const revision = window.HobunjiStorageQuota?.getSaveMetaLocaleRevision?.(); // Bypasses synchronous storage only when guarded writes can invalidate the cache.
    let metaRevision = forCompass ? undefined : window.HobunjiStorageQuota?.getSaveMetaRevision?.(); // Discovery writers must notice world-list changes; avoid the extra guard call on a compass cache hit.
    const cacheMatches = forCompass ? revision !== undefined && _discoveredLocalesCache.revision === revision
      : metaRevision !== undefined && _discoveredLocalesCache.metaRevision === metaRevision; // No guarded full revision means use a live read for discovery.
    if (allowRevision && cacheMatches && _discoveredLocalesCache.worldId === worldId && _discoveredLocalesCache.locales) {
      if (forCompass) _localeCompassHits++;
      return _discoveredLocalesCache.locales;
    }
    if (forCompass) { _localeCompassReads++; metaRevision = window.HobunjiStorageQuota?.getSaveMetaRevision?.(); } // A cache miss seeds both revision paths.
    try {
      if (allowRevision && metaRevision !== undefined && typeof window.WorldMetaStore?.loadDiscoveredLocales === 'function') {
        const locales = window.WorldMetaStore.loadDiscoveredLocales(worldId) ?? {};
        _discoveredLocalesCache = { worldId, raw: null, locales, revision, metaRevision };
        return locales; // Share the canonical guarded reader and its exact post-save seed.
      }
      const raw = localStorage.getItem('hobunjiSaveMeta') || 'null'; // Explicit map and unguarded discovery reads remain live.
      if (_discoveredLocalesCache.worldId !== worldId || _discoveredLocalesCache.raw !== raw) {
        const meta = JSON.parse(raw);
        _discoveredLocalesCache = {
          worldId, raw, locales: (meta?.worlds || []).find(w => w.id === worldId)?.discoveredLocales ?? {}, revision, metaRevision,
        };
      } else { _discoveredLocalesCache.revision = revision; _discoveredLocalesCache.metaRevision = metaRevision; }
      return _discoveredLocalesCache.locales;
    } catch {
      _discoveredLocalesCache = { worldId: null, raw: null, locales: null, revision: undefined, metaRevision: undefined }; // Corrupt or unreadable storage cannot reveal stale discoveries.
      return {};
    }
  }
  function _saveDiscoveredLocales(additions) {
    const worldId = deps.tothalWorldId();
    if (!worldId) return null;
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      const world = (meta?.worlds || []).find(w => w.id === worldId);
      if (!world) return null;
      const discovered = { ...world.discoveredLocales }; // Merge ONLY new discoveries into the fresh canonical world, never a cached snapshot.
      const saved = []; // Only newly persisted or upgraded records should produce discovery toasts.
      for (const [key, record] of Object.entries(additions)) {
        const current = discovered[key];
        if (current && (!record.entered || current.entered === true)) continue;
        discovered[key] = current ? { ...record, ...current, entered: true } : record; // Preserve an existing first-discovery year and metadata when upgrading an entry-only landmark.
        saved.push(key);
      }
      if (saved.length) {
        world.discoveredLocales = discovered;
        localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
      }
      // Do not seed a revision from a write which might have raced another tab; the next read validates canonical storage.
      _discoveredLocalesCache.revision = undefined;
      _discoveredLocalesCache.metaRevision = undefined;
      return saved;
    } catch { return null; } // Failed writes must not modify the cached object or claim a discovery succeeded.
  }

  // All currently-placed locale instances this session, fixed + randomly
  // stamped: [{ localeId, name, category, zoneId, col, row, fixed, alwaysVisible, shiftSecret }].
  function _allLocaleInstances(zoneFilter) {
    const out = FIXED_LOCALE_LANDMARKS.filter(f => zoneFilter === undefined || f.zoneId === zoneFilter).map(f => ({ localeId: f.localeId, name: f.name, category: f.category, zoneId: f.zoneId, col: f.col, row: f.row, fixed: true, alwaysVisible: false }));
    for (const zoneId of (typeof WildernessMapGenerator !== 'undefined' ? WildernessMapGenerator.zoneMapIds() : [])) {
      if (zoneFilter !== undefined && zoneId !== zoneFilter) continue; // Discovery never needs to expand other regions' locales.
      const layout = deps._zoneLayouts.get(zoneId);
      for (const inst of (layout?.localeInstances || [])) {
        out.push({ localeId: inst.localeId, name: inst.name, category: inst.category, zoneId, col: inst.x, row: inst.y, fixed: false,
          shiftSecret: !inst.alwaysVisible && (inst.shiftGeneratedSecret === true
            || (inst.shiftGeneratedSecret == null && (inst.category === 'ruin_entrance'
              || (inst.category === 'great_fey_shrine' && inst.localeId !== 'locale_banubu_shrine')))), // Older caches need category fallback; explicit authored opt-outs and always-visible locations stay persistent.
          alwaysVisible: !ENTER_ONLY_LOCALE_IDS.has(inst.localeId) && !!inst.alwaysVisible });
      }
    }
    return out;
  }

  const isBlossomHuntLocale = id => String(id || '').startsWith('locale_five_blossoms_'); // Seasonal puzzle trees are never map markers or selectable compass waypoints.
  const ENTER_ONLY_LOCALE_IDS = new Set(['locale_banubu_shrine']); // Only a successful interior visit may reveal these locales on the map.

  function localeDiscoveryKey(instance) {
    return instance?.shiftSecret
      ? `${instance.localeId}:tothal:${deps.currentTothalYear()}`
      : instance.localeId; // Shift-generated mysteries must be discovered again; fixed story landmarks retain history.
  }

  function localeIsDiscovered(instance, discovered) {
    const current = discovered[localeDiscoveryKey(instance)]; // New secret discoveries belong to a single Tothal cycle.
    const legacy = instance?.shiftSecret ? discovered[instance.localeId] : null; // Older saves used a non-year-qualified shrine id.
    const record = current || (legacy && Number(legacy.firstDiscoveredYear) === Number(deps.currentTothalYear()) ? legacy : null); // Keep a discovery from this very cycle after upgrading, but never reveal it in later Shifts.
    return ENTER_ONLY_LOCALE_IDS.has(instance.localeId) ? record?.entered === true : !!record;
  }

  function discoverEnteredLocale(localeId) {
    if (!ENTER_ONLY_LOCALE_IDS.has(localeId) || deps?.getCurrentArea?.() !== 'map_i_den_banubu') return false;
    const known = _loadDiscoveredLocales(false, true); // Guarded revision permits reuse; unguarded storage retains the live read.
    if (known[localeId]?.entered) return false;
    const instance = _allLocaleInstances().find(item => item.localeId === localeId);
    const additions = { [localeId]: { // Send only the proposed upgrade, not cached records.
      name: instance?.name || "Banubu's Cave",
      category: instance?.category || 'great_fey_shrine',
      firstDiscoveredYear: deps.currentTothalYear(), // Fresh canonical merge preserves an existing earlier discovery year.
      entered: true,
    } };
    const saved = _saveDiscoveredLocales(additions);
    if (!saved?.length) return false;
    deps.showToast?.("Discovered: Banubu's Cave", true);
    return true;
  }

  // Called whenever fog newly reveals ground in `zoneId` -- checks every
  // locale instance currently placed there against the just-revealed
  // radius and records its discovery for this Shift (permanently for fixed
  // landmarks). Discovery records only
  // *that* a locale was found, never *where* -- the map always draws
  // discovered locales from _allLocaleInstances()'s live current placement.
  // Shift secrets require rediscovery in each new cycle; permanent authored
  // locales retain their previous discoveries and current coordinates.
  function _checkLocaleDiscovery(zoneId, pc, pr) {
    let known = null; // Read once only if a local landmark could be discovered.
    let additions = null; // Only tentative new records; canonical metadata is re-read before merging.
    for (const inst of _allLocaleInstances(zoneId)) {
      _fogWork.localeChecks++;
      if (ENTER_ONLY_LOCALE_IDS.has(inst.localeId)) continue;
      const dist = Math.hypot(inst.col - pc, inst.row - pr);
      if (dist > FOG_REVEAL_RADIUS) continue;
      if (!known) {
        _fogWork.localeMetadataReads++;
        known = _loadDiscoveredLocales(false, true);
      }
      const discoveryKey = localeDiscoveryKey(inst); // Rerolled shrine map pins expire naturally with the previous Tothal year.
      if (localeIsDiscovered(inst, known) || additions?.[discoveryKey]) continue;
      if (!additions) additions = Object.create(null);
      additions[discoveryKey] = { name: inst.name, category: inst.category, firstDiscoveredYear: deps.currentTothalYear() };
    }
    if (!additions) return;
    const saved = _saveDiscoveredLocales(additions);
    for (const key of saved || []) deps.showToast?.(`Discovered: ${additions[key].name}`, true);
  }

  // Reveal only the new disk minus the previous disk. Each previous span is
  // already marked in this exact bitset, even when clipped at a map boundary.
  function _revealFogFrontier(entry, pc, pr, previous) {
    const R = FOG_REVEAL_RADIUS;
    const overlap = previous?.entry === entry && Math.abs(pc - previous.c) <= 2 * R && Math.abs(pr - previous.r) <= 2 * R;
    let changed = false;
    let checks = 0; // Count actual bitset visits (not already-proven overlap).
    _fogWork.passes++;
    if (overlap) _fogWork.frontier++; else _fogWork.full++;
    for (let dr = -R; dr <= R; dr++) {
      const row = pr + dr;
      if (row < 0 || row >= entry.rows) continue;
      const half = FOG_ROW_HALF_WIDTHS[dr + R];
      const lo = Math.max(0, pc - half), hi = Math.min(entry.cols - 1, pc + half);
      if (lo > hi) continue;
      const oldOffset = overlap ? row - previous.r : R + 1;
      if (Math.abs(oldOffset) > R) {
        for (let c = lo; c <= hi; c++) { checks++; if (_fogReveal(entry, c, row)) changed = true; }
        continue;
      }
      const oldHalf = FOG_ROW_HALF_WIDTHS[oldOffset + R];
      const leftEnd = Math.min(hi, previous.c - oldHalf - 1);
      const rightStart = Math.max(lo, previous.c + oldHalf + 1);
      for (let c = lo; c <= leftEnd; c++) { checks++; if (_fogReveal(entry, c, row)) changed = true; }
      for (let c = rightStart; c <= hi; c++) { checks++; if (_fogReveal(entry, c, row)) changed = true; }
    }
    _fogWork.tileChecks += checks;
    return changed;
  }

  let _lastFogRevealTile = null;
  let _fogDirty = true; // Set by PlayerTileEvents; world/year changes are caught by the idle re-check below.
  let _fogCheckedAt = -Infinity;
  const FOG_IDLE_RECHECK_MS = 1000; // Covers a Tothal Shift / world switch while standing still, and a missing event source.
  function updateZoneFogAroundPlayer() {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const fogDue = _fogDirty || nowMs < _fogCheckedAt || nowMs - _fogCheckedAt >= FOG_IDLE_RECHECK_MS || !window.PlayerTileEvents; // Existing tile/idle reveal cadence.
    if (!fogDue) return; // Stationary frames still do no lookups or string work.
    const currentArea = deps.getCurrentArea();
    // The scenery owner already rejects unchanged scene/layout/world/year identities. Do not throttle its collision registration on same-area replacements.
    const sceneryTiming = window.PerfProfiler?.begin?.('tile work: landmark scenery identity');
    try { window.WildernessLandmarkScenery?.update?.(); }
    finally { window.PerfProfiler?.end?.(sceneryTiming); }
    _fogDirty = false;
    _fogCheckedAt = nowMs;
    if (currentArea === 'map_i_den_banubu') discoverEnteredLocale('locale_banubu_shrine'); // The existing fog tick also handles interior entry without introducing a polling system.
    if (!deps._isZoneArea(currentArea)) return;
    const zoneId = currentArea;
    const scopeTiming = window.PerfProfiler?.begin?.('tile work: fog scope');
    let entry; // World/year/layout-scoped fog entry used for the current reveal.
    try { entry = _loadZoneFog(zoneId); }
    finally { window.PerfProfiler?.end?.(scopeTiming); }
    if (!entry) return;
    const player = deps.player;
    if (!Number.isFinite(player?.x) || !Number.isFinite(player?.y) || !Number.isFinite(deps.TILE) || deps.TILE <= 0) return;
    const pc = Math.floor(player.x / deps.TILE), pr = Math.floor(player.y / deps.TILE);
    if (!Number.isSafeInteger(pc) || !Number.isSafeInteger(pr)) return; // Invalid transition positions cannot establish a valid frontier.
    const previous = _lastFogRevealTile; // Cache entry identity includes world, Tothal year and map dimensions.
    const sameTile = previous?.entry === entry && previous.c === pc && previous.r === pr; // Fog bits are unchanged, but a replacement layout or failed discovery can require another locale check.
    if (!sameTile) {
      const frontierTiming = window.PerfProfiler?.begin?.('tile work: fog frontier');
      let changed; // Persist only genuinely new fog bits, exactly as before.
      try { changed = _revealFogFrontier(entry, pc, pr, previous); }
      finally { window.PerfProfiler?.end?.(frontierTiming); }
      _lastFogRevealTile = { entry, c: pc, r: pr };
      if (changed) {
        const saveTiming = window.PerfProfiler?.begin?.('tile work: fog persistence');
        try { _saveZoneFog(zoneId); }
        finally { window.PerfProfiler?.end?.(saveTiming); }
      }
    }
    const localeTiming = window.PerfProfiler?.begin?.('tile work: locale discovery');
    try { _checkLocaleDiscovery(zoneId, pc, pr); }
    finally { window.PerfProfiler?.end?.(localeTiming); }
  }

  // ── Wilderness map rendering (shared by the minimap widget and the
  // full-screen Map pane) ─────────────────────────────────────────────
  const WMAP_TERRAIN_COLORS = {
    grass: '#2f6b3a', weeds: '#3f7a3f', shrub: '#265a30', path: '#b8956a',
    rock: '#6b6f76', river: '#2f6fb8', stream: '#4f9bd9', waterfall: '#bfe9f7',
    tilled: '#5a4327', raised: '#7a6248', trench: '#2a1f16', paddy: '#33628a', ramp: '#8f8460',
  };
  const WMAP_LOCALE_COLORS = { dwelling: '#7fe89a', great_fey_shrine: '#c084fc', story_poi: '#6ec6f0', ruin_entrance: '#e0b04a', ruin_hole: '#ff7a3d', life_totem: '#6edb9b', misc: '#f0f0f0' }; // ruin_*: js/ruin-sites.js cliff entrances and burrow holes.
  let _waypointCacheWorldId = null; // Used to avoid parsing the full save-meta JSON on every 30 Hz compass update.
  let _waypointCache; // `undefined` means this world's waypoint has not been loaded yet; null means it has no waypoint.
  let _threatDiscoveryCacheWorldId = null; // Used with the year below so den/camp discoveries survive reloads without leaking across worlds or Shifts.
  let _threatDiscoveryCacheYear = null;
  let _threatDiscoveryCache;

  function _worldSaveRecord() {
    const worldId = deps.tothalWorldId();
    if (!worldId) return null;
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      const world = (meta?.worlds || []).find(w => w.id === worldId);
      return world ? { meta, world } : null;
    } catch { return null; }
  }

  function _loadWaypoint() {
    const worldId = deps.tothalWorldId() || null;
    if (_waypointCacheWorldId !== worldId) {
      _waypointCacheWorldId = worldId;
      _waypointCache = undefined;
    }
    if (_waypointCache === undefined) _waypointCache = _worldSaveRecord()?.world?.mapWaypoint || null;
    const saved = _waypointCache;
    if (!saved) return null;
    // Temporary camps and dens move when the Tothal Shift rebuilds the
    // wilderness. Never point the compass at an obsolete previous-year tile.
    // Startup compass reads can precede calendar restoration. Hide mismatched
    // cycles without deleting the saved target; explicit cleanup owns deletion.
    if (saved.source === 'threat' && saved.year !== deps.currentTothalYear()) return null;
    return saved;
  }

  function _saveWaypoint(waypoint) {
    const record = _worldSaveRecord();
    if (!record) return;
    if (waypoint) record.world.mapWaypoint = waypoint;
    else delete record.world.mapWaypoint;
    try {
      localStorage.setItem('hobunjiSaveMeta', JSON.stringify(record.meta));
      _waypointCacheWorldId = deps.tothalWorldId() || null;
      _waypointCache = waypoint ? { ...waypoint } : null;
    } catch {}
  }

  function _loadDiscoveredThreats() {
    const worldId = deps.tothalWorldId() || null;
    const year = deps.currentTothalYear();
    if (_threatDiscoveryCacheWorldId === worldId && _threatDiscoveryCacheYear === year && _threatDiscoveryCache) return _threatDiscoveryCache;
    const record = _worldSaveRecord();
    const saved = record?.world?.discoveredThreats;
    _threatDiscoveryCacheWorldId = worldId;
    _threatDiscoveryCacheYear = year;
    _threatDiscoveryCache = saved?.year === year && saved.markers && typeof saved.markers === 'object'
      ? { ...saved.markers }
      : {};
    // Reading during the default Day-1 calendar must not erase a later cycle's
    // folder-restored discoveries. The cycle-keyed cache reloads after hydration;
    // a real new discovery replaces obsolete records through the write path.
    return _threatDiscoveryCache;
  }

  function _saveDiscoveredThreats(markers) {
    const record = _worldSaveRecord();
    if (!record) return;
    const year = deps.currentTothalYear();
    const clean = { ...markers };
    record.world.discoveredThreats = { year, markers: clean };
    try {
      localStorage.setItem('hobunjiSaveMeta', JSON.stringify(record.meta));
      _threatDiscoveryCacheWorldId = deps.tothalWorldId() || null;
      _threatDiscoveryCacheYear = year;
      _threatDiscoveryCache = clean;
    } catch {}
  }

  function rememberDiscoveredThreat(threatKey, info) {
    if (!threatKey || !info || !Number.isFinite(info.col) || !Number.isFinite(info.row)) return;
    const markers = _loadDiscoveredThreats();
    markers[threatKey] = {
      kind: info.kind === 'den' ? 'den' : 'camp',
      zoneId: info.zoneId, col: info.col, row: info.row,
      ...(info.kind === 'den' ? { denKey:info.denKey || String(threatKey).replace(/^den:/, '') } : {}),
      label: info.label || (info.kind === 'den' ? 'Animal Den' : 'Bandit Camp'),
    };
    _saveDiscoveredThreats(markers);
  }

  function forgetDiscoveredThreat(threatKey) {
    if (!threatKey) return;
    const markers = _loadDiscoveredThreats();
    if (markers[threatKey]) {
      delete markers[threatKey];
      _saveDiscoveredThreats(markers);
    }
    clearWaypointForThreat(threatKey);
  }

  function _reconcileDiscoveredThreatKind(zoneId, kind, activeThreats) {
    const markers = _loadDiscoveredThreats();
    const activeByKey = new Map((activeThreats || []).map(threat => [threat.discoveryKey, threat]));
    let changed = false;
    for (const [key, marker] of Object.entries(markers)) {
      if (marker.kind !== kind || marker.zoneId !== zoneId) continue;
      const active = activeByKey.get(key);
      if (!active) {
        delete markers[key];
        clearWaypointForThreat(key);
        changed = true;
        continue;
      }
      if (marker.col !== active.col || marker.row !== active.row) {
        markers[key] = { ...marker, col: active.col, row: active.row, label: active.label || marker.label };
        changed = true;
      }
    }
    if (changed) _saveDiscoveredThreats(markers);
  }

  function reconcileDiscoveredCamps(zoneId, activeCamps) {
    _reconcileDiscoveredThreatKind(zoneId, 'camp', activeCamps);
  }

  function _visibleLandmarks(zoneId) {
    const discovered = _loadDiscoveredLocales();
    const landmarks = [];
    for (const inst of _allLocaleInstances()) {
      if (isBlossomHuntLocale(inst.localeId) || inst.zoneId !== zoneId || (!inst.alwaysVisible && !localeIsDiscovered(inst, discovered))) continue;
      landmarks.push({
        id: `locale:${inst.localeId}`, source: 'locale', localeId: inst.localeId,
        label: inst.name, category: inst.category || 'misc', zoneId,
        col: inst.col + 0.5, row: inst.row + 0.5,
      });
    }
    const caveMaps = new Map((window.CaveSiteSystem?.sitesForZone?.(zoneId) || []).map(site => [`${zoneId}:${site.denId}`,site.mapId])); // Single identity lookup covers live and saved cave markers in this map key.
    const threats = new Map(Object.entries(_loadDiscoveredThreats()));
    for (const [runtimeKey, info] of window.BanditCamps?.perceivedThreats || []) {
      threats.set(info.discoveryKey || runtimeKey, info);
    }
    for (const [key, info] of threats) {
      if (info.zoneId !== zoneId) continue;
      landmarks.push({
        id: `threat:${key}`, source: 'threat', threatKey: key,
        label: info.kind === 'den' ? (window.CaveSiteSystem?.mapLabelFor?.(caveMaps.get(info.denKey || String(key).replace(/^den:/, ''))) || 'Unexplored cave') : (info.label || 'Bandit Camp'),
        category: info.kind === 'den' ? 'den' : 'camp', zoneId,
        col: info.col, row: info.row, year: deps.currentTothalYear(),
      });
    }
    landmarks.push(...(window.BurdenDeliveries?.mapMarkers?.(zoneId) || []));
    return landmarks;
  }

  function _resolvedWaypoint(forCompass = false) {
    const saved = _loadWaypoint();
    if (!saved) return null;
    if (saved.source === 'locale') {
      if (isBlossomHuntLocale(saved.localeId)) return null; // Old saved waypoints cannot reveal a hidden blossom's location.
      if (ENTER_ONLY_LOCALE_IDS.has(saved.localeId) && !localeIsDiscovered({ localeId: saved.localeId }, _loadDiscoveredLocales(forCompass))) return null; // Hide stale previously-selected Banubu waypoints until the cave is actually entered.
      const live = _allLocaleInstances().find(inst => inst.localeId === saved.localeId);
      if (!live && (saved.category === 'life_totem' || saved.category === 'ruin_entrance'
          || (saved.category === 'great_fey_shrine' && saved.localeId !== 'locale_banubu_shrine'))) return null; // A site that vanished in the Shift cannot keep its old waypoint.
      if (live?.shiftSecret && !localeIsDiscovered(live, _loadDiscoveredLocales(forCompass))) return null; // A waypoint cannot reveal a new year's undiscovered secret.
      return live ? { ...saved, zoneId: live.zoneId, col: live.col + 0.5, row: live.row + 0.5, label: live.name } : saved;
    }
    if (saved.source === 'delivery') return window.BurdenDeliveries?.mapMarkers?.(saved.zoneId)?.find(marker => marker.id === saved.id) || null; // Follows the marker; gone once delivered or recovered.
    let resolvedThreat; // Prefer the first matching live marker before consulting remembered discoveries.
    for (const [runtimeKey, info] of window.BanditCamps?.perceivedThreats || []) {
      if ((info.discoveryKey || runtimeKey) !== saved.threatKey) continue;
      resolvedThreat = info;
      break;
    }
    resolvedThreat ||= _loadDiscoveredThreats()[saved.threatKey];
    return resolvedThreat ? { ...saved, zoneId: resolvedThreat.zoneId, col: resolvedThreat.col, row: resolvedThreat.row, label: resolvedThreat.label || saved.label } : saved;
  }

  function _sameWaypoint(a, b) { return !!a && !!b && a.id === b.id; }

  function setWaypoint(landmark) {
    if (!landmark || isBlossomHuntLocale(landmark.localeId) || !Number.isFinite(landmark.col) || !Number.isFinite(landmark.row)) return;
    const saved = {
      id: landmark.id, source: landmark.source, label: landmark.label,
      zoneId: landmark.zoneId, col: landmark.col, row: landmark.row,
      category: landmark.category || 'misc',
      ...(landmark.localeId ? { localeId: landmark.localeId } : {}),
      ...(landmark.threatKey ? { threatKey: landmark.threatKey, year: deps.currentTothalYear() } : {}),
    };
    _saveWaypoint(saved);
    deps.showToast(`Compass waypoint: ${saved.label}`, true);
    renderWildernessMapPanel();
  }

  function clearWaypoint({ silent = false } = {}) {
    const previous = _loadWaypoint();
    if (!previous) return;
    _saveWaypoint(null);
    if (!silent) deps.showToast('Compass waypoint cleared.', false);
    renderWildernessMapPanel();
  }

  function clearWaypointForThreat(threatKey) {
    const waypoint = _loadWaypoint();
    if (waypoint?.source === 'threat' && waypoint.threatKey === threatKey) clearWaypoint({ silent: true });
  }

  function getCompassWaypoint() {
    if (!deps) return null; // NavigationCompass starts polling before game.js injects WildernessMap deps; no world means no valid waypoint yet.
    const waypoint = _resolvedWaypoint(true);
    return waypoint ? { ...waypoint } : null;
  }

  let _mapMarkerHits = []; // Used by the map canvas click handler to select the landmark whose rendered marker was tapped.

  function _drawWildernessMapOnCanvas(canvas, zoneId, opts = {}) {
    _mapMarkerHits = [];
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, w, h);
    const localLayout = deps.localCargoMapLayout?.(zoneId); // Settled maps use known terrain, not wilderness fog.
    const layout = localLayout || (zoneId ? deps._zoneLayouts.get(zoneId) : null);
    if (!layout) {
      ctx.fillStyle = 'rgba(255,255,255,0.4)';
      ctx.font = '13px ' + getComputedStyle(document.body).fontFamily; // Canvas text uses the same typeface as the live gameplay UI.
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('Not yet explored', w / 2, h / 2);
      return;
    }
    const cols = layout.cols, rows = layout.rows;
    const scaleX = w / cols, scaleY = h / rows;
    const entry = localLayout ? null : _loadZoneFog(zoneId);
    const revealedTiles = new Map(); // Used for anti-aliased region boundaries after all terrain fills are painted.
    for (const tile of layout.tiles) {
      if (!localLayout && !_fogIsRevealed(entry, tile.c, tile.r)) continue;
      ctx.fillStyle = WMAP_TERRAIN_COLORS[tile.type] || WMAP_TERRAIN_COLORS.grass;
      ctx.fillRect(tile.c * scaleX, tile.r * scaleY, scaleX + 0.35, scaleY + 0.35);
      const elevation = Number(tile.elevTier ?? tile.elevation ?? 0) || 0;
      if (elevation > 0) {
        ctx.fillStyle = `rgba(255,255,255,${Math.min(0.18, elevation * 0.035)})`;
        ctx.fillRect(tile.c * scaleX, tile.r * scaleY, scaleX + 0.35, scaleY + 0.35);
      }
      revealedTiles.set(`${tile.c},${tile.r}`, { ...tile, elevation });
    }

    // Thin black seams separate adjacent terrain regions on the same
    // elevation; heavier seams describe actual elevation changes. Painting
    // vector paths over a high-resolution square canvas keeps both much less
    // blocky than the former floor/ceil-per-tile renderer.
    const sameElevationEdges = new Path2D();
    const elevationEdges = new Path2D();
    const addEdge = (path, x1, y1, x2, y2) => { path.moveTo(x1, y1); path.lineTo(x2, y2); };
    for (const tile of revealedTiles.values()) {
      const right = revealedTiles.get(`${tile.c + 1},${tile.r}`);
      const down = revealedTiles.get(`${tile.c},${tile.r + 1}`);
      if (right && (right.type !== tile.type || right.elevation !== tile.elevation)) {
        addEdge(right.elevation === tile.elevation ? sameElevationEdges : elevationEdges,
          (tile.c + 1) * scaleX, tile.r * scaleY, (tile.c + 1) * scaleX, (tile.r + 1) * scaleY);
      }
      if (down && (down.type !== tile.type || down.elevation !== tile.elevation)) {
        addEdge(down.elevation === tile.elevation ? sameElevationEdges : elevationEdges,
          tile.c * scaleX, (tile.r + 1) * scaleY, (tile.c + 1) * scaleX, (tile.r + 1) * scaleY);
      }
    }
    ctx.save();
    ctx.strokeStyle = 'rgba(0,0,0,0.78)'; ctx.lineWidth = Math.max(1.25, Math.min(scaleX, scaleY) * 0.2);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke(sameElevationEdges);
    ctx.strokeStyle = 'rgba(0,0,0,0.94)'; ctx.lineWidth = Math.max(2, Math.min(scaleX, scaleY) * 0.34);
    ctx.stroke(elevationEdges);
    ctx.restore();

    const markerR = Math.max(3, Math.min(scaleX, scaleY) * 1.4);
    const discovered = _loadDiscoveredLocales();
    const selectedWaypoint = _resolvedWaypoint();
    const interactiveLandmarks = new Map(_visibleLandmarks(zoneId).map(landmark => [landmark.id, landmark]));
    for (const inst of _allLocaleInstances()) {
      if (inst.zoneId !== zoneId || isBlossomHuntLocale(inst.localeId)) continue;
      if (!inst.alwaysVisible && !localeIsDiscovered(inst, discovered)) continue;
      const mx = (inst.col + 0.5) * scaleX, my = (inst.row + 0.5) * scaleY;
      ctx.beginPath();
      ctx.arc(mx, my, markerR, 0, Math.PI * 2);
      ctx.fillStyle = WMAP_LOCALE_COLORS[inst.category] || WMAP_LOCALE_COLORS.misc;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 1; ctx.stroke();
      const landmark = interactiveLandmarks.get(`locale:${inst.localeId}`);
      if (landmark) _mapMarkerHits.push({ landmark, x: mx, y: my, radius: Math.max(12, markerR * 1.8) });
    }
    // Dens/camps sensed by a companion are remembered for this world and
    // Tothal year, so their danger markers survive a page reload. Destroyed
    // camps are removed; dens remain geographic discoveries until the next
    // Shift even while their current pack is dead.
    const threatMarkerR = Math.max(4, markerR * 1.2);
    for (const landmark of interactiveLandmarks.values()) {
      if (landmark.source !== 'threat') continue;
      const mx = landmark.col * scaleX, my = landmark.row * scaleY;
      ctx.beginPath();
      ctx.arc(mx, my, threatMarkerR, 0, Math.PI * 2);
      ctx.fillStyle = landmark.category === 'den' ? '#8f805b' : '#c0392b';
      ctx.fill();
      ctx.strokeStyle = '#2a0d0a'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = '#fff2d0';
      ctx.font = `bold ${Math.max(7, Math.round(threatMarkerR * 1.1))}px system-ui`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(landmark.category === 'den' ? '▲' : '!', mx, my + 0.5);
      _mapMarkerHits.push({ landmark, x: landmark.col * scaleX, y: landmark.row * scaleY, radius: Math.max(12, threatMarkerR * 1.8) });
    }
    // Drop-off points and the player's left or stolen cargo (js/burden-deliveries.js). Shown through the fog.
    for (const landmark of interactiveLandmarks.values()) {
      if (landmark.source !== 'delivery') continue;
      const mx = landmark.col * scaleX, my = landmark.row * scaleY;
      ctx.beginPath();
      ctx.arc(mx, my, threatMarkerR, 0, Math.PI * 2);
      ctx.fillStyle = landmark.color;
      ctx.fill();
      ctx.strokeStyle = '#2a1c05'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = '#1a1004';
      ctx.font = `bold ${Math.max(7, Math.round(threatMarkerR * 1.1))}px system-ui`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(landmark.symbol, mx, my + 0.5);
      _mapMarkerHits.push({ landmark, x: mx, y: my, radius: Math.max(12, threatMarkerR * 1.8) });
    }
    // An accepted bounty's target camp, once its actual location is known
    // (see updateBountyTracking, game.js) -- a gold skull marker so it
    // reads as "wanted target" rather than the red ! of a sensed threat or
    // an ordinary discovered-locale dot. Stays up until the camp is
    // confirmed destroyed, at which point the bounty completes and this is
    // pruned from _bountyMarkers itself.
    const bountyMarkerR = Math.max(4, markerR * 1.25);
    for (const info of window.BountyBoard.markers.values()) {
      if (info.zoneId !== zoneId) continue;
      const mx = info.col * scaleX, my = info.row * scaleY;
      ctx.beginPath();
      ctx.arc(mx, my, bountyMarkerR, 0, Math.PI * 2);
      ctx.fillStyle = '#e0b23c';
      ctx.fill();
      ctx.strokeStyle = '#4a3308'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = '#2a1c05';
      ctx.font = `bold ${Math.max(7, Math.round(bountyMarkerR * 1.1))}px system-ui`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('☠', mx, my + 0.5);
    }
    // Garanki Gabu's live position, drawn as his own portrait (the same
    // baked head-with-cosmetics canvas his world model and dialogue
    // portrait use — see makeNpcWalker's avatarFrontCanvas, game.js)
    // instead of a plain dot, so he reads as a person to go find rather
    // than another static map marker. Tracks whichever zone he's actually
    // in right now, independent of which zone tab the player happens to be
    // standing in or viewing.
    const garanki = deps.npcWalkers.find(w => w.rec?.id === 'garanki_gabu');
    if (garanki && garanki.area === zoneId && garanki.avatarFrontCanvas) {
      const gx = garanki.root.position.x * scaleX, gy = garanki.root.position.z * scaleY;
      const gr = Math.max(4, markerR * 1.3);
      ctx.save();
      ctx.beginPath();
      ctx.arc(gx, gy, gr, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(garanki.avatarFrontCanvas, gx - gr, gy - gr, gr * 2, gr * 2);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(gx, gy, gr, 0, Math.PI * 2);
      ctx.strokeStyle = '#f0d060'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    if (opts.showPlayer) {
      const player = deps.player;
      const mx = (player.x / deps.TILE) * scaleX, my = (player.y / deps.TILE) * scaleY;
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(3, markerR * 0.8), 0, Math.PI * 2);
      ctx.fillStyle = '#f9e28a';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    if (selectedWaypoint?.zoneId === zoneId) {
      const mx = selectedWaypoint.col * scaleX, my = selectedWaypoint.row * scaleY;
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(7, markerR * 1.9), 0, Math.PI * 2);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(2, markerR * 0.45); ctx.stroke();
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(9, markerR * 2.35), 0, Math.PI * 2);
      ctx.strokeStyle = '#58d8ff'; ctx.lineWidth = Math.max(2, markerR * 0.35); ctx.stroke();
    }
  }

  function _renderLandmarkList(zoneId) {
    const listEl = document.getElementById('wmapLandmarkList');
    const statusTextEl = document.getElementById('wmapWaypointStatusText');
    const clearButton = document.getElementById('wmapWaypointClearBtn');
    if (!listEl || !statusTextEl || !clearButton) return;
    const selected = _resolvedWaypoint();
    statusTextEl.textContent = selected
      ? `Compass waypoint: ${selected.label}${selected.zoneId !== zoneId ? ` (${deps.WMAP_ZONE_LABELS[selected.zoneId] || selected.zoneId})` : ''}`
      : 'No compass waypoint selected.';
    clearButton.hidden = !selected;
    clearButton.onclick = selected ? () => clearWaypoint() : null;
    const landmarks = _visibleLandmarks(zoneId);
    listEl.replaceChildren();
    if (!landmarks.length) {
      listEl.innerHTML = '<div class="wmap-gathering-empty">No discovered locations in this region yet.</div>';
      return;
    }
    for (const landmark of landmarks) {
      const row = document.createElement('div');
      row.className = 'wmap-landmark-row';
      const label = document.createElement('div');
      label.className = 'wmap-landmark-label';
      const dot = document.createElement('i');
      dot.style.background = landmark.color ? landmark.color : landmark.category === 'den' ? '#d7c59a'
        : landmark.category === 'camp' ? '#ef6657'
        : (WMAP_LOCALE_COLORS[landmark.category] || WMAP_LOCALE_COLORS.misc);
      label.append(dot, document.createTextNode(landmark.label));
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'wmap-waypoint-btn';
      const active = _sameWaypoint(selected, landmark);
      button.classList.toggle('active', active);
      button.textContent = active ? 'Clear' : 'Set waypoint';
      button.addEventListener('click', () => active ? clearWaypoint() : setWaypoint(landmark));
      row.append(label, button);
      listEl.appendChild(row);
    }
  }

  let _wmapActiveZone = null;
  function renderWildernessMapPanel() {
    const tabsEl = document.getElementById('wmapZoneTabs');
    const canvas = document.getElementById('wildernessMapCanvas');
    if (!tabsEl || !canvas) return;
    const currentArea = deps.getCurrentArea();
    const zoneIds = (typeof WildernessMapGenerator !== 'undefined') ? [...WildernessMapGenerator.zoneMapIds()] : [];
    for (const id of ['farm', 'town']) { // Show settled areas only while they have a dropped-cargo marker.
      if (window.BurdenDeliveries?.mapMarkers?.(id)?.some(marker => marker.id.startsWith('lost:'))) zoneIds.unshift(id);
    }
    if (!zoneIds.length) { tabsEl.innerHTML = ''; _drawWildernessMapOnCanvas(canvas, null); return; }
    if (!_wmapActiveZone || !zoneIds.includes(_wmapActiveZone)) {
      _wmapActiveZone = zoneIds.includes(currentArea) ? currentArea : zoneIds[0];
    }
    tabsEl.innerHTML = '';
    for (const zoneId of zoneIds) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wmap-zone-tab' + (zoneId === _wmapActiveZone ? ' active' : '');
      btn.textContent = deps.WMAP_ZONE_LABELS[zoneId] || ({ farm: 'Farm', town: 'Hobunji Hollow' })[zoneId] || zoneId;
      btn.addEventListener('click', () => { _wmapActiveZone = zoneId; renderWildernessMapPanel(); });
      tabsEl.appendChild(btn);
    }
    _drawWildernessMapOnCanvas(canvas, _wmapActiveZone, { showPlayer: currentArea === _wmapActiveZone });
    _renderLandmarkList(_wmapActiveZone);
  }

  function _bindMapCanvas() {
    const canvas = document.getElementById('wildernessMapCanvas');
    if (!canvas || canvas.dataset.waypointBound === '1') return;
    canvas.dataset.waypointBound = '1';
    canvas.addEventListener('click', event => {
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) * canvas.width / rect.width;
      const y = (event.clientY - rect.top) * canvas.height / rect.height;
      const hit = _mapMarkerHits
        .map(candidate => ({ candidate, distance: Math.hypot(candidate.x - x, candidate.y - y) }))
        .filter(entry => entry.distance <= entry.candidate.radius)
        .sort((a, b) => a.distance - b.distance)[0]?.candidate;
      if (!hit) return;
      const selected = _resolvedWaypoint();
      _sameWaypoint(selected, hit.landmark) ? clearWaypoint() : setWaypoint(hit.landmark);
    });
  }

  const originalInit = init;
  init = function initWithMapControls(injectedDeps) {
    originalInit(injectedDeps);
    _bindMapCanvas();
  };

  window.WildernessMap = {
    init,
    updateFogAroundPlayer: updateZoneFogAroundPlayer,
    discoverEnteredLocale, // Explicit entry hook also used by BanubuSnore's already-registered lightweight scheduler.
    renderMapPanel: renderWildernessMapPanel,
    setWaypoint,
    clearWaypoint,
    clearWaypointForThreat,
    rememberDiscoveredThreat,
    forgetDiscoveredThreat,
    reconcileDiscoveredCamps,
    getDiscoveredThreats: () => ({ ..._loadDiscoveredThreats() }),
    getCompassWaypoint,
    _test: Object.freeze({ visibleLandmarks:_visibleLandmarks }),
    getDebug: () => ({ activeZone: _wmapActiveZone, waypoint: _resolvedWaypoint(), visibleLandmarks: _wmapActiveZone ? _visibleLandmarks(_wmapActiveZone).length : 0, rememberedThreats: Object.keys(_loadDiscoveredThreats()).length, localeCompassReads: _localeCompassReads, localeCompassHits: _localeCompassHits, fogWork: { ..._fogWork } }),
  };
})();
