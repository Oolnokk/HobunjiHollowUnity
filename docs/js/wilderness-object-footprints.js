// Shared generated-object footprint ownership for wilderness locale placement and live camp clearings.
// A multi-tile boulder is one object: never keep orphaned rendered/collision tiles
// when a later locale displaces any part of its footprint.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WildernessObjectFootprints = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function isBoulder(tile) {
    return !!tile && (tile.generatedObjectType === 'undiggableBoulder'
      || tile.rockKind === 'undiggableBoulder' || !!tile.boulderId);
  }

  function boulderCells(zone, startC, startR) {
    const rows = zone?.tiles; // Source grid used by the temporary-camp migration/clearing adapter.
    const origin = rows?.[startR]?.[startC]; // Seed must still belong to the original solid formation.
    if (!isBoulder(origin)) return [];
    const groupId = origin.boulderId || null; // Exact ID separates independently generated touching rocks.
    const visited = new Set(); // Four-connected seed expansion; never scan every zone tile per camp.
    const queue = [[startC, startR]]; // BFS worklist of candidates belonging to this one formation.
    const cells = []; // Only positively matched tiles are returned to the caller.
    for (let i = 0; i < queue.length; i++) {
      const [c, r] = queue[i]; // Next candidate in the bounded flood fill.
      if (c < 0 || r < 0 || c >= (zone?.cols || 0) || r >= (zone?.rows || 0)) continue;
      const key = c + ',' + r; // Deduplicates queue entries near turns and forks.
      if (visited.has(key)) continue;
      visited.add(key);
      const tile = rows?.[r]?.[c]; // Retains the source tile before a camp temporarily paints grass.
      if (!isBoulder(tile) || (tile.boulderId || null) !== groupId) continue;
      cells.push([c, r]);
      queue.push([c + 1, r], [c - 1, r], [c, r + 1], [c, r - 1]);
    }
    return cells;
  }

  function localePlacementBoxes(instance) {
    const boxes = []; // Precomputed once per camp-view build, rather than for each temporary-locale candidate.
    const floor = instance?.footprint || instance; // New locales export the painted area; older ones may carry width and height directly.
    if (floor && [floor.x, floor.y, floor.w, floor.h].every(value => Number.isFinite(Number(value)))
      && Number(floor.w) > 0 && Number(floor.h) > 0) {
      boxes.push({ x: Number(floor.x), y: Number(floor.y), w: Number(floor.w), h: Number(floor.h) });
    }
    for (const object of instance?.objects || []) {
      if (!object || ![object.x, object.y].every(value => value != null && Number.isFinite(Number(value)))) continue;
      const width = Number(object.w), height = Number(object.h); // An old locale object without authored dimensions still occupies its original one-tile cell.
      boxes.push({ x: Number(object.x), y: Number(object.y),
        w: Number.isFinite(width) && width > 0 ? width : 1,
        h: Number.isFinite(height) && height > 0 ? height : 1 });
    }
    return boxes;
  }

  function localeBlocksSite(instance, col, row, margin = 1.5) {
    const x = col + 0.5, z = row + 0.5; // Proposed scenery center in final wilderness tile units.
    const pad = Math.max(0, Number(margin) || 0); // Visual overhang margin shared by locale-aware landmark placement.
    let hasBox = false; // Legacy locales lacking footprint metadata retain their old anchor-radius safeguard.
    const matches = (box, defaultSize = false) => {
      if (!box || ![box.x, box.y].every(value => value != null && Number.isFinite(Number(value)))) return false;
      const bx = Number(box.x), by = Number(box.y); // Rectangle origin is in final wilderness tile units.
      const w = defaultSize && !(Number(box.w) > 0) ? 1 : Number(box.w);
      const h = defaultSize && !(Number(box.h) > 0) ? 1 : Number(box.h);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return false;
      hasBox = true;
      return x >= bx - pad && x <= bx + w + pad && z >= by - pad && z <= by + h + pad;
    };
    if (matches(instance?.footprint)) return true; // Authored painted floor, not merely the entrance or locale anchor.
    if (matches(instance?.footprint ? null : instance)) return true; // Pre-metadata saves have top-left + size.
    for (const object of instance?.objects || []) {
      if (matches(object, true)) return true; // Older decorative objects default to a one-tile collider when their dimensions were omitted.
    }
    if (hasBox) return false;
    const anchorX = Number(instance?.x ?? instance?.col), anchorY = Number(instance?.y ?? instance?.row); // Older locale instances may have only an anchor.
    return Number.isFinite(anchorX) && Number.isFinite(anchorY) && Math.hypot(col - anchorX, row - anchorY) < 6; // Preserve the original seed's anchor-only compatibility policy.
  }

  function sourceLayout(zone) {
    return zone?.sourceLayout || zone; // Bandit and tribal systems use synthetic tile views of the same generator-owned layout.
  }

  const temporaryLocaleSites = new WeakMap(); // Source layout -> active temporary instance rectangles, removed on release or collected with that layout.
  const exactTemporaryCells = new WeakMap(); // Rebuilt only after a stamp/release; exact tile checks never scan camp rectangles.
  function reserveTemporaryLocale(zone, instance) {
    const layout = sourceLayout(zone); // Both source scenery and per-faction campsite views resolve to one reservation authority.
    if (!layout || typeof layout !== 'object' || !instance?.id || !instance.site) return;
    let sites = temporaryLocaleSites.get(layout); // Reuse the existing per-map registry across multiple camp types.
    if (!sites) { sites = new Map(); temporaryLocaleSites.set(layout, sites); }
    sites.set(instance.id, instance.site);
    exactTemporaryCells.delete(layout);
  }
  function releaseTemporaryLocale(zone, instance) {
    const layout = sourceLayout(zone); // Release from the same source layout used at stamping time.
    if (temporaryLocaleSites.get(layout)?.delete(instance?.id)) exactTemporaryCells.delete(layout);
  }
  function isTemporaryLocaleReserved(zone, col, row, margin = 1) {
    const layout = sourceLayout(zone);
    const sites = temporaryLocaleSites.get(layout);
    if (!sites?.size) return false;
    if (margin === 0 && Number.isInteger(col) && Number.isInteger(row)) {
      let cells = exactTemporaryCells.get(layout); // Lazily materialize exact cells after the last footprint mutation.
      if (!cells) {
        cells = new Set();
        for (const site of sites.values()) {
          for (let r = Math.ceil(site.y); r < site.y + site.h; r++)
            for (let c = Math.ceil(site.x); c < site.x + site.w; c++) cells.add(c + ',' + r);
        }
        exactTemporaryCells.set(layout, cells);
      }
      return cells.has(col + ',' + row);
    }
    for (const site of sites.values()) if (col >= site.x - margin && col < site.x + site.w + margin
      && row >= site.y - margin && row < site.y + site.h + margin) return true;
    return false;
  }

  const sceneryReservationCells = new WeakMap(); // One already-indexed set per live zone layout; unrelated maps never share rock reservations.

  function reserveScenery(zone, sites) {
    if (!zone || typeof zone !== 'object') return 0;
    const cells = new Set(); // Flatten small decorative overhangs into blocked tile keys for O(1) temporary-locale lookups.
    for (const site of sites || []) {
      const col = Number(site?.point?.col), row = Number(site?.point?.row); // Exact planned scene coordinates, not the nearest locale entrance.
      if (!Number.isInteger(col) || !Number.isInteger(row)) continue;
      const radius = site?.kind === 'brokenPillar' ? 2 : 1; // Fallen shafts and scattered authored chips extend beyond the central pillar tile.
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
        const c = col + dx, r = row + dy;
        if (c >= 0 && r >= 0 && c < zone.cols && r < zone.rows) cells.add(c + ',' + r);
      }
    }
    sceneryReservationCells.set(zone, cells);
    return cells.size;
  }

  function isSceneryReserved(zone, col, row) {
    return !!sceneryReservationCells.get(sourceLayout(zone))?.has(col + ',' + row); // Lightweight camp views use the source layout's precomputed permanent rock reservations.
  }

  // Every locale already on a map: the generator's own and the stamped camps and forts.
  function placedLocaleBoxes(zone) {
    const layout = sourceLayout(zone);
    return [...(layout?.localeInstances || []).flatMap(instance => localePlacementBoxes(instance).slice(0, 1)),
      ...(temporaryLocaleSites.get(layout)?.values() || [])];
  }

  // Enumerate existing reservations once per search, rather than asking every
  // tile to scan every camp or constructing a competing reservation registry.
  function visitPlacementReservations(zone, mark) {
    const layout = sourceLayout(zone);
    for (const site of temporaryLocaleSites.get(layout)?.values() || []) mark(site.x,site.y,site.w,site.h);
    for (const key of sceneryReservationCells.get(layout) || []) {
      const [col,row] = key.split(',').map(Number);
      mark(col,row,1,1);
    }
  }

  function clearExportedObjects(workspace, objectIds) {
    const ids = new Set([...(objectIds || [])].filter(id => id !== undefined && id !== null && id !== '')); // All selected generated objects are cleared by identity.
    if (!ids.size) return { objects: 0, tiles: 0 };
    let tiles = 0; // Diagnostic count of every root/plateau overlay changed.
    for (const map of workspace?.maps || []) {
      for (const tile of Object.values(map?.tiles || {})) {
        if (!ids.has(tile?.generatedObjectId)) continue;
        // These tile types are object overlays, not permanent terrain. Preserve
        // plateau and elevation metadata so the underlying ground remains intact.
        if (tile.type === 'rock' || tile.type === 'shrub' || tile.type === 'weeds') tile.type = 'grass';
        delete tile.generatedObjectId;
        delete tile.generatedObjectType;
        delete tile.generatedObjectOreKind;
        delete tile.floraKind;
        delete tile.rockKind;
        delete tile.boulderId;
        tiles++;
      }
    }
    if (Array.isArray(workspace?.objects)) workspace.objects = workspace.objects.filter(object => !ids.has(object?.id));
    if (Array.isArray(workspace?.furniture)) workspace.furniture = workspace.furniture.filter(object => !ids.has(object?.generatedObjectId) && !ids.has(object?.id));
    return { objects: ids.size, tiles };
  }

  return { isBoulder, boulderCells, placedLocaleBoxes, localePlacementBoxes, localeBlocksSite, reserveScenery, isSceneryReserved, reserveTemporaryLocale, releaseTemporaryLocale, isTemporaryLocaleReserved, visitPlacementReservations, clearExportedObjects };
});
