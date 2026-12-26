// Temporary locales: locales stamped into an *already-generated* wilderness
// zone by scanning for an existing site, rather than reserving space before
// terrain generates (see stampLocale/stampLocales in wilderness-map-
// generator.js for the "fixed" counterpart this deliberately mirrors the
// vocabulary of). A temporary locale doesn't invent new ground: it finds a
// rectangle matching its own footprint that is (1) all one elevation,
// (2) free of anything "unique" (dens, caves, structures, other stamped
// locales), and (3) free of river/path/water tiles -- clears whatever
// flora/resource clutter is sitting there, paints the locale's own tiles/
// objects in, and remembers exactly what it cleared so the site can be
// released back to normal later without a full zone regeneration.
//
// Authored the same way as any other locale (docs/tools/locale-editor/),
// distinguished only by `placement.mode === 'temporary'`. Bandit camps are
// the first consumer (see docs/js/bandit-gang-generator.js and docs/config/
// bandits/bandit-gang-config.json) but this module has no bandit-specific
// code in it -- it just places/clears/releases footprints.
//
// Operates on a generic "zone" object shaped like the wilderness
// generator's own workspace/map: { cols, rows, tiles: tiles[y][x], objects,
// entry: {x,y} }, where a tile carries { height|elevation, water, path,
// ramp, waterfall, occupiedBy } and an object carries { id, type, x, y, w,
// h, occupiedBy-marking already applied to its tiles }. game.js's
// _zoneLayouts cache entries are exactly this shape (they *are* the
// generator's own workspace/map, kept around after generateZoneWorkspace
// returns), so this module can run against them directly at runtime, long
// after the zone first generated.
(function (root) {
  'use strict';

  // Object types that a temporary locale is allowed to bulldoze on its way
  // in (flora/resource clutter placed by placeFloraAndResources). Anything
  // NOT in this list is treated as unique/blocking and the site search
  // avoids it entirely -- dens, caves, structures, other locales' carrier
  // objects, etc. Deliberately an allowlist (not a blocklist of "unique"
  // types) so an unrecognized future object type defaults to blocking
  // rather than silently getting bulldozed.
  const DEFAULT_CLEARABLE_TYPES = new Set([
    'copse', 'tree', 'bush', 'fruitBush', 'shrub', 'vegetation',
    'diggableRockOre', 'rock', 'rockOutcrop', 'resourceNode', 'flora'
  ]);

  function tileHeight(t) { return (t && (t.height ?? t.elevation)) || 0; }

  function tileAt(zone, x, y) {
    if (x < 0 || y < 0 || x >= zone.cols || y >= zone.rows) return null;
    return (zone.tiles && zone.tiles[y]) ? (zone.tiles[y][x] || null) : null;
  }

  function objectAt(zone, id) {
    return (zone.objects || []).find(o => o.id === id) || null;
  }

  // Footprint bbox of a locale's painted tiles, exactly like
  // wilderness-map-generator.js's localeFootprintBBox.
  function footprintBBox(locale) {
    return root.WildernessPlacementRules.footprintBBox(locale);
  }

  // objectsById is optional: findSite passes a prebuilt index so a zone with
  // thousands of clutter objects isn't linearly re-scanned per occupied tile.
  function isBlocked(zone, x, y, clearableTypes, objectsById = null) {
    const t = tileAt(zone, x, y);
    if (!root.WildernessPlacementRules.temporaryTerrainAllowed(t)) return true;
    // A complete reservation mask is built in blockedSummedArea. Legacy/lightweight
    // footprint providers may only expose the per-point scenery check.
    if (!root.WildernessObjectFootprints?.visitPlacementReservations && root.WildernessObjectFootprints?.isSceneryReserved?.(zone,x,y)) return true;
    if (!t.occupiedBy) {
      // A generated solid with missing occupancy metadata is not empty space.
      // Otherwise a temporary locale can stamp on an unregistered boulder/ore
      // without the removable object snapshot needed to clear its collider.
      return !!(root.WildernessObjectFootprints?.isBoulder(t)
        || t.rockKind === 'diggableRockOre' || t.generatedObjectType === 'diggableRockOre');
    }
    const obj = objectsById ? (objectsById.get(t.occupiedBy) || null) : objectAt(zone, t.occupiedBy);
    // An occupied tile with no resolvable object (e.g. a locale's own
    // reserved-but-not-yet-painted buffer) is treated as blocking -- safest
    // default when the occupant can't be identified.
    return !root.WildernessPlacementRules.temporaryOccupantAllowed(obj,clearableTypes);
  }

  // First object per id, matching objectAt's Array.find semantics.
  function indexObjectsById(zone) {
    const byId = new Map();
    for (const obj of (zone.objects || [])) if (obj && !byId.has(obj.id)) byId.set(obj.id, obj);
    return byId;
  }

  // Summed-area table of isBlocked() over the whole zone, so findSite can ask
  // "is any tile in this rect blocked?" in O(1) per candidate instead of
  // re-walking w*h tiles (and, before the id index, every zone object per
  // occupied tile) for each of the zone's cols*rows candidates. Porakaneki
  // camps stamp every wilderness zone on their first tick, so the old scan
  // was a ~1s main-thread hitch.
  function blockedSummedArea(zone, clearableTypes) {
    const cols = zone.cols, rows = zone.rows, stride = cols + 1;
    const objectsById = indexObjectsById(zone);
    const buried = zone.zoneId == null ? [] : [
      ...(root.RuinSites?.knownBuriedReservations?.(zone.zoneId)||[]),
      ...(root.WildTreasure?.placementReservations?.(zone.zoneId)||[]),
    ]; // Read-only snapshots; never generate a buried site from a camp search.
    const reserved = root.WildernessPlacementRules.reservedPointMask(zone,buried,root.WildernessObjectFootprints);
    const sums = new Int32Array(stride * (rows + 1));
    for (let y = 0; y < rows; y++) {
      let rowCount = 0;
      for (let x = 0; x < cols; x++) {
        if (reserved[y*cols+x] || isBlocked(zone,x,y,clearableTypes,objectsById)) rowCount++;
        sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + rowCount;
      }
    }
    return sums;
  }

  function rectHasBlocked(sums, cols, x, y, w, h) {
    const stride = cols + 1;
    return sums[(y + h) * stride + x + w] - sums[y * stride + x + w] - sums[(y + h) * stride + x] + sums[y * stride + x] > 0;
  }

  function rectIsFlat(zone, x, y, w, h) {
    const targetH = tileHeight(tileAt(zone, x, y));
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        if (Math.abs(tileHeight(tileAt(zone, xx, yy)) - targetH) > 0.05) return false;
      }
    }
    return true;
  }

  // Exhaustive scan, shuffled by the given rng so repeated calls (placing
  // several camp instances in one zone) don't all cluster on the first hit
  // — the footprint is small and instances are rare enough per zone that
  // scanning every candidate is cheap and (unlike random sampling) never
  // misses a real spot that exists.
  function findSite(zone, locale, opts = {}) {
    const bbox = footprintBBox(locale);
    if (!bbox) return null;
    const placement = locale.placement || {};
    const clearance = Math.max(0, Math.round(opts.clearanceTiles ?? placement.clearanceTiles ?? 2));
    const requireFlat = (opts.requiresFlatGround ?? placement.requiresFlatGround) !== false;
    const clearableTypes = opts.clearableTypes || DEFAULT_CLEARABLE_TYPES;
    const minDistFromEntry = Math.max(0, Number(opts.minDistanceFromEntry ?? placement.minDistanceFromEntry) || 0);
    // Generic keep-away list: [{ col, row, minDistance }, ...]. Nothing here
    // knows or cares what the points represent (another system's camp
    // center, a den mouth, whatever) -- it's the same "stay this far from
    // this spot" idea minDistFromEntry already expresses for the zone entry,
    // just for an arbitrary caller-supplied set of points instead of one
    // fixed one.
    const avoidPoints = Array.isArray(opts.avoidPoints) ? opts.avoidPoints : [];
    // Hard chunk exclusions are separate from avoidPoints so callers may relax
    // a cosmetic distance buffer without ever relaxing "these camps cannot
    // share a streamed wilderness chunk." Each entry is either "cx,cz" or
    // { cx, cz }; used only by the candidate filter below.
    const avoidChunks = new Set((Array.isArray(opts.avoidChunks) ? opts.avoidChunks : []).map(entry => {
      if (typeof entry === 'string') return entry;
      const cx = Number(entry?.cx), cz = Number(entry?.cz);
      return Number.isFinite(cx) && Number.isFinite(cz) ? `${Math.floor(cx)},${Math.floor(cz)}` : '';
    }).filter(Boolean));
    // Uses WildernessChunks' real 16-tile stream size when available; callers
    // may inject the same value explicitly for tests or parser-time placement.
    const chunkSizeTiles = Math.max(1, Math.floor(Number(opts.chunkSizeTiles)
      || Number(root.WildernessChunks?.constants?.CHUNK_TILES) || 16));
    const w = bbox.w + clearance * 2, h = bbox.h + clearance * 2;
    if (w > zone.cols || h > zone.rows) return null;

    const touchesAvoidedChunk = (x, y) => {
      if (!avoidChunks.size) return false;
      const minCx = Math.floor(x / chunkSizeTiles);
      const maxCx = Math.floor((x + w - 1) / chunkSizeTiles);
      const minCz = Math.floor(y / chunkSizeTiles);
      const maxCz = Math.floor((y + h - 1) / chunkSizeTiles);
      for (let cz = minCz; cz <= maxCz; cz++) {
        for (let cx = minCx; cx <= maxCx; cx++) if (avoidChunks.has(`${cx},${cz}`)) return true;
      }
      return false;
    }; // Used for every shuffled candidate before the more expensive tile-by-tile fit scan.

    const rng = opts.rng || Math.random;
    const blockedSums = blockedSummedArea(zone, clearableTypes);
    const candidates=[];
    const preferred=opts.preferredPoint,radius=Number(opts.searchRadiusTiles); // Optional local placement bound.
    const bounded=Number.isFinite(radius)&&radius>=0&&Number.isFinite(preferred?.col)&&Number.isFinite(preferred?.row);
    const minX=bounded?Math.max(0,Math.ceil(preferred.col-radius-w/2)):0,maxX=bounded?Math.min(zone.cols-w,Math.floor(preferred.col+radius-w/2)):zone.cols-w;
    const minY=bounded?Math.max(0,Math.ceil(preferred.row-radius-h/2)):0,maxY=bounded?Math.min(zone.rows-h,Math.floor(preferred.row+radius-h/2)):zone.rows-h;
    for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++)
      if(!bounded||Math.hypot(x+w/2-preferred.col,y+h/2-preferred.row)<=radius)candidates.push({x,y});
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = candidates[i]; candidates[i] = candidates[j]; candidates[j] = tmp;
    }
    // Optional positional preference ranks viable sites by closeness; it never
    // overrides blocked terrain, entry buffers, rival camps or stream chunks.
    if (preferred && Number.isFinite(Number(preferred.col)) && Number.isFinite(Number(preferred.row))) {
      const targetX = Number(preferred.col) - w * 0.5; // Candidate rectangle origin nearest the desired world-space center.
      const targetY = Number(preferred.row) - h * 0.5; // Same distance calculation for the row axis.
      candidates.sort((a, b) => ((a.x - targetX) ** 2 + (a.y - targetY) ** 2)
        - ((b.x - targetX) ** 2 + (b.y - targetY) ** 2));
    }
    // `spread` takes the site farthest from every other locale instead of a
    // random one; the jitter keeps yearly layouts from repeating exactly.
    const placed=opts.spread&&!preferred?root.WildernessObjectFootprints?.placedLocaleBoxes?.(zone):null;
    if(placed?.length){
      for(const c of candidates)c.spread=root.WildernessPlacementRules.gapToNearest({x:c.x,y:c.y,w,h},placed)*(0.85+rng()*0.15);
      candidates.sort((a,b)=>b.spread-a.spread);
    }
    let siteChecks=0; // Limit optional geometry checks to terrain-valid candidates.
    for (const c of candidates) {
      if (touchesAvoidedChunk(c.x, c.y)) continue;
      if (minDistFromEntry > 0 && zone.entry) {
        const dist = Math.hypot((c.x + w / 2) - zone.entry.x, (c.y + h / 2) - zone.entry.y);
        if (dist < minDistFromEntry) continue;
      }
      if (avoidPoints.length) {
        const cx = c.x + w / 2, cy = c.y + h / 2;
        const tooClose = avoidPoints.some(p => {
          const minDistance = Number(p?.minDistance) || 0;
          return minDistance > 0 && Math.hypot(cx - Number(p.col), cy - Number(p.row)) < minDistance;
        });
        if (tooClose) continue;
      }
      // Fits when no tile is blocked and, if required, the rect is one height.
      if (!rectHasBlocked(blockedSums, zone.cols, c.x, c.y, w, h) && (!requireFlat || rectIsFlat(zone, c.x, c.y, w, h))) {
        const site={x:c.x,y:c.y,w,h,clearance,bbox};
        if(typeof opts.acceptSite==='function'){
          if(Number.isFinite(opts.maxSiteChecks)&&siteChecks>=opts.maxSiteChecks)return null;
          siteChecks++;
          if(!opts.acceptSite(site))continue; // Reject visible or otherwise invalid sites before stamping.
        }
        return site;
      }
    }
    return null;
  }

  function markOccupied(zone, id, x, y, w, h) {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const t = tileAt(zone, xx, yy);
        if (t) t.occupiedBy = id;
      }
    }
  }

  function clearOccupied(zone, x, y, w, h) {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const t = tileAt(zone, xx, yy);
        if (t) t.occupiedBy = null;
      }
    }
  }

  let _instanceSeq = 0;

  // Places `locale` into `zone` at a freshly-found site, clearing and
  // snapshotting any flora it bulldozes so release() can put it all back.
  // Returns an "instance" record — the caller (bandit-gang-generator.js)
  // is expected to persist this alongside its own bookkeeping (which tents
  // are still alive, etc) and hand it back to release() later.
  // One big pad serves every camp that names it (`sharedPad`): they are never
  // occupied at once, so `shareWith`, another holder, does not block it. The
  // pad is theirs by design, so spacing rules that pick open ground do not apply.
  // Worlds without pads fall back to the holder's own site.
  function findSharedSite(zone, locale, opts) {
    const holder = opts.shareWith, footprints = root.WildernessObjectFootprints, bbox = footprintBBox(locale);
    const pad = ((zone.sourceLayout || zone).runtimeClearings || []).find(c => c.use === opts.sharedPad);
    // Stand exactly where the holder stands, unless it is somehow off the pad.
    const held = holder?.site;
    const exact = held && (!pad || (held.x >= pad.x - 1 && held.y >= pad.y - 1 && held.x + held.w <= pad.x + pad.w + 1 && held.y + held.h <= pad.y + pad.h + 1));
    const target = exact ? held : pad;
    if (!target || !bbox) return null;
    const clearance = exact ? held.clearance : opts.clearanceTiles ?? 2;
    if (holder) footprints?.releaseTemporaryLocale?.(zone, holder);
    const site = findSite(zone, locale, { clearableTypes: opts.clearableTypes, requiresFlatGround: opts.requiresFlatGround,
      clearanceTiles: clearance, rng: opts.rng, preferredPoint: { col: target.x + target.w / 2, row: target.y + target.h / 2 },
      searchRadiusTiles: exact ? 0 : Math.max(0, Math.min(pad.w - bbox.w, pad.h - bbox.h) / 2 - clearance) + 1 });
    if (holder) footprints?.reserveTemporaryLocale?.(zone, holder);
    return site;
  }

  // The generator's reusable pads that this footprint fits, in the order the
  // caller prefers their uses, smallest first and shuffled among equals.
  function findPadSite(zone, locale, opts) {
    const bbox = footprintBBox(locale), rng = opts.rng || Math.random;
    if (!bbox) return null;
    const margin = (opts.clearanceTiles ?? 2) * 2, w = bbox.w + margin, h = bbox.h + margin;
    const rank = pad => { const i = opts.padUses.indexOf(pad.use); return i < 0 ? opts.padUses.length : i; };
    const pads = ((zone.sourceLayout || zone).runtimeClearings || []).filter(pad => pad.w >= w && pad.h >= h && pad.use !== 'big') // The big pad is the chiefs'.
      
      .map(pad => ({ pad, roll: rng() })).sort((a, b) => rank(a.pad) - rank(b.pad) || a.pad.w - b.pad.w || a.roll - b.roll);
    for (const { pad } of pads) {
      const site = findSite(zone, locale, { ...opts, preferredPoint: { col: pad.x + pad.w / 2, row: pad.y + pad.h / 2 },
        searchRadiusTiles: Math.min(pad.w - w, pad.h - h) / 2 + 1 });
      if (site) return site;
    }
    return null;
  }

  function stamp(zone, locale, opts = {}) {
    // Reserved pads are tried first (`padUses`); every other rule still applies,
    // and the open search follows.
    let site = opts.sharedPad ? findSharedSite(zone, locale, opts) : null;
    if (!site && opts.padUses) site = findPadSite(zone, locale, opts);
    if (!site) { // Elsewhere, leave the pads free while there is any other room.
      const held = (zone.sourceLayout || zone).runtimeClearings || [];
      if (held.length) site = findSite(zone, locale, { ...opts, acceptSite: spot => (!opts.acceptSite || opts.acceptSite(spot))
        && held.every(c => spot.x >= c.x + c.w || spot.y >= c.y + c.h || spot.x + spot.w <= c.x || spot.y + spot.h <= c.y) });
    }
    site ||= findSite(zone, locale, opts);
    if (!site) return null;
    const { x: spotX, y: spotY, w: paddedW, h: paddedH, clearance, bbox } = site;
    const anchorX = spotX + clearance - bbox.minC;
    const anchorY = spotY + clearance - bbox.minR;
    const instanceId = opts.instanceId || `templocale_${locale.id}_${Date.now().toString(36)}_${(_instanceSeq++).toString(36)}`;

    // Snapshot every object fully/partially inside the padded rect that's
    // about to be bulldozed (flora/resource clutter only -- findSite already
    // refused any site with a blocking object in it), plus a per-tile
    // snapshot of occupiedBy/height flags so release() can restore both the
    // objects and the exact tile state a fresh generation would have left.
    const clearableTypes = opts.clearableTypes || DEFAULT_CLEARABLE_TYPES;
    const removedObjects = [];
    const seen = new Set();
    for (let yy = spotY; yy < spotY + paddedH; yy++) {
      for (let xx = spotX; xx < spotX + paddedW; xx++) {
        const t = tileAt(zone, xx, yy);
        const occId = t && t.occupiedBy;
        if (!occId || seen.has(occId)) continue;
        seen.add(occId);
        const obj = objectAt(zone, occId);
        if (obj && clearableTypes.has(obj.type)) removedObjects.push(obj);
      }
    }
    for (const obj of removedObjects) {
      const idx = zone.objects.indexOf(obj);
      if (idx >= 0) zone.objects.splice(idx, 1);
      clearOccupied(zone, obj.x, obj.y, obj.w || 1, obj.h || 1);
    }

    const tileSnapshot = {};
    for (const key of Object.keys(locale.tiles || {})) {
      const [c, r] = key.split(',').map(Number);
      const wx = anchorX + c, wy = anchorY + r;
      const t = tileAt(zone, wx, wy);
      if (!t) continue;
      tileSnapshot[`${wx},${wy}`] = { path: !!t.path, water: !!t.water, terrain: t.terrain, waterfall: !!t.waterfall };
    }

    markOccupied(zone, instanceId, spotX, spotY, paddedW, paddedH);

    for (const [key, tileDef] of Object.entries(locale.tiles || {})) {
      const [c, r] = key.split(',').map(Number);
      const tile = tileAt(zone, anchorX + c, anchorY + r);
      if (!tile) continue;
      if (tileDef.type === 'path') tile.path = true;
      else if (tileDef.type === 'river' || tileDef.type === 'stream') { tile.water = true; tile.terrain = tileDef.type; }
      else if (tileDef.type === 'waterfall') tile.waterfall = true;
    }

    const stampedObjectIds = [];
    for (const objDef of (locale.objects || [])) {
      const worldX = anchorX + objDef.col, worldY = anchorY + objDef.row;
      const id = `${instanceId}_${objDef.id}`;
      const stamped = {
        id, type: objDef.kind === 'tent' ? 'tent' : objDef.kind,
        key: objDef.key, label: objDef.label,
        x: worldX, y: worldY, w: objDef.w, h: objDef.h, rot: objDef.rot || 0,
        temporaryLocaleInstanceId: instanceId,
        interactable: objDef.interactable ? { ...objDef.interactable } : null,
        destroyed: false,
      };
      zone.objects.push(stamped);
      markOccupied(zone, id, worldX, worldY, objDef.w, objDef.h);
      stampedObjectIds.push(id);
    }

    const instance = {
      id: instanceId,
      localeId: locale.id,
      category: locale.category,
      anchorX, anchorY,
      site: { x: spotX, y: spotY, w: paddedW, h: paddedH },
      stampedObjectIds,
      removedObjectSnapshots: removedObjects.map(o => ({ ...o })),
      tileSnapshot,
      createdAt: Date.now(),
    };
    root.WildernessObjectFootprints?.reserveTemporaryLocale?.(zone,instance); // The common map layout now knows the full reservation even though camps use cloned tile views.
    return instance;
  }

  // Undoes stamp(): removes every object the instance placed, clears the
  // reservation, restores the tile flags and flora objects that were there
  // before -- functionally identical to what a fresh generation would have
  // produced for that footprint, without re-running the whole generator.
  function release(zone, instance) {
    if (!instance) return;
    root.WildernessObjectFootprints?.releaseTemporaryLocale?.(zone,instance); // Reopening the site also reopens scenery placement for a later shift.
    clearOccupied(zone, instance.site.x, instance.site.y, instance.site.w, instance.site.h);
    zone.objects = (zone.objects || []).filter(o => o.temporaryLocaleInstanceId !== instance.id);

    for (const [key, snap] of Object.entries(instance.tileSnapshot || {})) {
      const [x, y] = key.split(',').map(Number);
      const t = tileAt(zone, x, y);
      if (!t) continue;
      t.path = snap.path; t.water = snap.water; t.terrain = snap.terrain; t.waterfall = snap.waterfall;
    }
    for (const obj of (instance.removedObjectSnapshots || [])) {
      zone.objects.push({ ...obj });
      markOccupied(zone, obj.id, obj.x, obj.y, obj.w || 1, obj.h || 1);
    }
  }

  // Convenience: every tent-kind object this instance placed that's still
  // standing (destroyed=false). A camp counts as "cleared" once this is empty.
  function livingTents(zone, instance) {
    return (zone.objects || []).filter(o =>
      o.temporaryLocaleInstanceId === instance.id && o.type === 'tent' && !o.destroyed);
  }

  root.TemporaryLocales = {
    footprintBBox, findSite, stamp, release, livingTents,
    DEFAULT_CLEARABLE_TYPES,
  };
})(typeof window !== 'undefined' ? window : globalThis);

// Keep the terrain-aware fixed-locale matcher, Cloud Forest, and wilderness-
// entry refinements in their own modules, but load them synchronously here:
// this script already sits after wilderness-map-generator.js and before
// border-terrain.js in docs/index.html. Loading terrain matching first lets
// later zone adapters wrap its generator methods without bypassing it.
if (typeof document !== 'undefined' && document.currentScript) {
  const localeTerrainSrc = new URL('locale-terrain-placement.js', document.currentScript.src).href; // Shared fixed-locale terrain matcher used by the game and Wilderness Lab.
  const cloudRuntimeSrc = new URL('cloud-forest-runtime.js?v=20261226h7aa4a0b', document.currentScript.src).href;
  const entryCorridorSrc = new URL('wilderness-entry-corridor.js?v=20261205gateStage1', document.currentScript.src).href;
  // The earlier wilderness-generation script group already loaded/installed this module with a versioned URL.
  // Never load it a second time from an unversioned URL: older browser caches could silently replace its API.
  if (!window.LocaleTerrainPlacement) document.write('<script src="' + localeTerrainSrc + '"></' + 'script>');
  document.write('<script src="' + cloudRuntimeSrc + '"></' + 'script><script src="' + entryCorridorSrc + '"></' + 'script>');
}