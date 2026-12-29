// Terrain-aware locale placement for generated wilderness workspaces.
//
// Legacy locales remain owned by wilderness-map-generator.js. Only locales
// with `terrainAnchors` and/or `embeddedTiles` are diverted here, after the
// base wilderness has finished generating. That lets authored landmarks
// search for existing terrain (water, plateau faces, height bands, etc.) and
// optionally carve part of themselves into raised plateau geometry without
// changing the generator's long-standing placement behavior for old content.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.LocaleTerrainPlacement = api;
    if (root.WildernessMapGenerator) api.install(root.WildernessMapGenerator);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CARDINAL = Object.freeze([
    { dx: 0, dy: -1, facing: 'north' },
    { dx: 1, dy: 0, facing: 'east' },
    { dx: 0, dy: 1, facing: 'south' },
    { dx: -1, dy: 0, facing: 'west' },
  ]);

  const footprintPolicy = typeof module === 'object' && module.exports
    ? require('./wilderness-object-footprints.js')
    : globalThis.WildernessObjectFootprints; // Shared generated-object ownership removes every plateau/root overlay together.
  const placementRules = typeof module === 'object' && module.exports
    ? require('./wilderness-placement-rules.js') : (typeof window!=='undefined'?window:globalThis).WildernessPlacementRules; // Shared exported terrain compatibility.
  const CLEARABLE_GENERATED_TYPES = new Set([
    'copse', 'tree', 'fallenLog', 'stump', 'bush', 'fruitBush', 'mushroomPatch',
    'beehive', 'foragePlant', 'shrub', 'vegetation', 'diggableRockOre',
    'undiggableBoulder', 'rock', 'rockOutcrop', 'resourceNode', 'flora',
  ]);
  const HARD_BLOCKING_TYPES = new Set([
    'structure', 'caveOpening', 'secretCaveOpening', 'animalDen', 'rootTotem',
    'statue', 'treasureDigspot', 'rareHerb', 'submergedPillar',
  ]);

  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

  function hasTerrainRules(locale) {
    // Den-entrance templates carry terrain anchors too, but they are rules for
    // wilderness-map-generator's den placement (js/den-cliff-placement.js),
    // not locales to stamp — they always go to the base generator.
    if (locale?.category === 'den_entrance' || locale?.category === 'life_totem') return false;
    return !!locale && (
      Object.keys(locale.terrainAnchors || {}).length > 0 ||
      Object.keys(locale.embeddedTiles || {}).length > 0
    );
  }

  function parseCellKey(key) {
    const parts = String(key).split(',').map(Number); // Parsed local coordinates are reused by every locale compiler pass.
    return Number.isFinite(parts[0]) && Number.isFinite(parts[1]) ? { c: parts[0], r: parts[1] } : null;
  }

  function rootMap(workspace) {
    if (!workspace || !Array.isArray(workspace.maps)) return null;
    return workspace.maps.find(map => map && !map.isSubmap) || workspace.maps[0] || null;
  }

  function plateauMaps(workspace) {
    const maps = new Map(); // Group id -> plateau submap used when an embedded locale carves or fills that mesa mask.
    for (const map of workspace?.maps || []) {
      if (map?.isSubmap && map.plateauGroupId) maps.set(map.plateauGroupId, map);
    }
    return maps;
  }

  function plateauElevations(workspace) {
    const elevations = new Map(); // Group id -> numeric tier used by terrain/height matching.
    for (const group of workspace?.plateauGroups || []) {
      if (group?.id && Number.isFinite(Number(group.elevation))) elevations.set(group.id, Number(group.elevation));
    }
    return elevations;
  }

  function inferGenerationScale(workspace, sourceWidth) {
    const map = rootMap(workspace); // Root dimensions allow direct scale inference in standalone lab generation.
    const width = Number(sourceWidth);
    if (map && Number.isFinite(width) && width > 0) {
      const ratio = map.cols / width; // Existing generator expands each source tile into a square block (normally 2x).
      if (Number.isFinite(ratio) && ratio >= 1 && Math.abs(ratio - Math.round(ratio)) < 0.001) return Math.round(ratio);
    }
    const note = String(map?.generatedFrom?.note || ''); // Zone-generation calls do not expose sourceWidth, so reuse the generator's exported note.
    const match = note.match(/after\s+([0-9]+(?:\.[0-9]+)?)x\s+tile-density/i);
    if (match) return Math.max(1, Math.round(Number(match[1]) || 1));
    return 2;
  }

  function sourceKey(c, r) { return `${c},${r}`; }

  function scaledCellEntries(record, scale, transformValue) {
    const output = new Map(); // Expanded final-grid cells make terrain-aware locales match legacy locale physical scale.
    for (const [key, raw] of Object.entries(record || {})) {
      const parsed = parseCellKey(key);
      if (!parsed) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const c = parsed.c * scale + dx; // Final-grid local column used directly against exported wilderness coordinates.
          const r = parsed.r * scale + dy; // Final-grid local row used directly against exported wilderness coordinates.
          output.set(sourceKey(c, r), { c, r, sourceC: parsed.c, sourceR: parsed.r, value: transformValue ? transformValue(raw) : raw });
        }
      }
    }
    return output;
  }

  function normalizeHeightRule(raw) {
    const mode = ['any', 'range', 'relativeRange'].includes(raw?.mode) ? raw.mode : 'any'; // Editor-compatible height mode used during constraint evaluation.
    const min = raw?.min == null || raw?.min === '' ? null : Number(raw.min); // Optional lower bound used by range/relativeRange.
    const max = raw?.max == null || raw?.max === '' ? null : Number(raw.max); // Optional upper bound used by range/relativeRange.
    return { mode, min: Number.isFinite(min) ? min : null, max: Number.isFinite(max) ? max : null };
  }

  function normalizeProbe(raw, embedded) {
    const rule = {
      terrain: ['any', 'water', 'river', 'stream', 'plateau', 'plateauCliff', 'boundaryCliff', 'ground', 'free'].includes(raw?.terrain) ? raw.terrain : (embedded ? 'plateau' : 'plateauCliff'),
      facing: ['any', 'north', 'east', 'south', 'west'].includes(raw?.facing) ? raw.facing : 'any',
      height: normalizeHeightRule(raw?.height),
    }; // Shared normalized constraint record used by candidate scoring and diagnostics.
    if (embedded) rule.carveToLocaleFloor = raw?.carveToLocaleFloor !== false;
    else {
      rule.strength = ['required', 'preferred', 'avoid'].includes(raw?.strength) ? raw.strength : 'required';
      rule.weight = Math.max(0.1, Number(raw?.weight) || 1);
    }
    return rule;
  }

  function scaledProbeEntries(record, scale) {
    const output = new Map(); // Cliff probes expand only along their authored face so density scaling does not turn one cliff edge into a required solid NxN cliff block.
    for (const [key, raw] of Object.entries(record || {})) {
      const parsed = parseCellKey(key);
      if (!parsed) continue;
      const rule = normalizeProbe(raw, false);
      const isCliff = rule.terrain === 'plateauCliff' || rule.terrain === 'boundaryCliff';
      if (isCliff && rule.facing !== 'any' && scale > 1) {
        const lowSideRelative = rule.height?.mode === 'relativeRange' && rule.height?.max != null && rule.height.max <= 0; // A Δ0-or-lower cliff probe denotes the low side, so density expansion must sample the edge touching the higher neighbor rather than the outward high-side edge.
        for (let i = 0; i < scale; i++) {
          const dx = rule.facing === 'west' ? (lowSideRelative ? scale - 1 : 0) : rule.facing === 'east' ? (lowSideRelative ? 0 : scale - 1) : i;
          const dy = rule.facing === 'north' ? (lowSideRelative ? scale - 1 : 0) : rule.facing === 'south' ? (lowSideRelative ? 0 : scale - 1) : i;
          const c = parsed.c * scale + dx;
          const r = parsed.r * scale + dy;
          output.set(sourceKey(c, r), { c, r, sourceC: parsed.c, sourceR: parsed.r, value: rule });
        }
        continue;
      }
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const c = parsed.c * scale + dx;
          const r = parsed.r * scale + dy;
          output.set(sourceKey(c, r), { c, r, sourceC: parsed.c, sourceR: parsed.r, value: rule });
        }
      }
    }
    return output;
  }

  function compileLocale(locale, scale) {
    const tiles = scaledCellEntries(locale.tiles, scale, raw => ({ type: raw?.type || 'grass' })); // Expanded generated footprint tiles painted after a site is selected.
    const probes = scaledProbeEntries(locale.terrainAnchors, scale); // Cliff probes become the correct face strip after tile-density expansion; ordinary probes still fill their scaled source cell.
    const embedded = scaledCellEntries(locale.embeddedTiles, scale, raw => normalizeProbe(raw, true)); // Expanded footprint cells that must overlap host terrain.
    const all = [...tiles.values(), ...probes.values(), ...embedded.values()]; // Every authored point constrains legal anchor bounds.
    if (!all.length || !tiles.size) return null;
    const minC = Math.min(...all.map(cell => cell.c)); // Minimum local C used to derive anchor scan limits.
    const minR = Math.min(...all.map(cell => cell.r)); // Minimum local R used to derive anchor scan limits.
    const maxC = Math.max(...all.map(cell => cell.c)); // Maximum local C used to derive anchor scan limits.
    const maxR = Math.max(...all.map(cell => cell.r)); // Maximum local R used to derive anchor scan limits.
    const footprintValues = [...tiles.values()]; // Generated footprint bounds drive clearance rather than distant probes.
    const footprint = {
      minC: Math.min(...footprintValues.map(cell => cell.c)),
      minR: Math.min(...footprintValues.map(cell => cell.r)),
      maxC: Math.max(...footprintValues.map(cell => cell.c)),
      maxR: Math.max(...footprintValues.map(cell => cell.r)),
    }; // Final-grid local footprint bounds used for clearance checks and diagnostics.
    return { locale, scale, tiles, probes, embedded, bounds: { minC, minR, maxC, maxR }, footprint };
  }

  function tileRecord(map, c, r) {
    if (!map || c < 0 || r < 0 || c >= map.cols || r >= map.rows) return null;
    return map.tiles?.[sourceKey(c, r)] || null;
  }

  function tileTier(context, c, r) {
    const tile = tileRecord(context.root, c, r); // Root tile record provides ramp metadata and plateau-group membership.
    if (!tile) return 0;
    if (Number.isFinite(Number(tile.rampElevation))) return Number(tile.rampElevation);
    const groupTier = context.plateauElev.get(tile.plateau); // Exported plateau id resolves through workspace.plateauGroups.
    if (Number.isFinite(groupTier)) return groupTier;
    return 0;
  }

  function tileGeneratedType(tile) { return tile?.generatedObjectType || null; }

  function tileGeneratedId(tile) { return tile?.generatedObjectId || null; }

  function waterKind(tile) {
    return placementRules.waterwayKind(tile);
  }

  function isBoundaryCliffTile(tile) {
    return !!(tile?.borderEscarpment || tile?.generatedBorderEscarpment || tile?.distantBoundaryLandscape); // Exported generator metadata distinguishes perimeter escarpments from ordinary plateau mass.
  }

  function cliffInfo(context, c, r, requestedKind = 'any', requestedFacing = 'any') {
    const selfTile = tileRecord(context.root, c, r); // Boundary classification must inspect both sides of the height break, not only the sampled cell.
    const selfTier = tileTier(context, c, r); // Candidate cell tier anchors comparisons to its four orthogonal neighbors.
    let best = null; // Largest matching local tier drop identifies the requested face/facing direction.
    for (const direction of CARDINAL) {
      const neighborC = c + direction.dx;
      const neighborR = r + direction.dy;
      const neighborTile = tileRecord(context.root, neighborC, neighborR);
      const neighborTier = tileTier(context, neighborC, neighborR); // Adjacent tier used to detect either side of a cliff.
      const kind = (isBoundaryCliffTile(selfTile) || isBoundaryCliffTile(neighborTile)) ? 'boundary' : 'plateau'; // Any face touching exported boundary-escarpment terrain belongs to the wilderness perimeter, even when sampled from its low side.
      if (requestedKind !== 'any' && kind !== requestedKind) continue;
      const drop = selfTier - neighborTier;
      if (drop > 0.5) {
        const faceFacing = direction.facing;
        if (requestedFacing !== 'any' && faceFacing !== requestedFacing) continue;
        if (!best || drop > best.drop) best = { drop, facing: faceFacing, highTier: selfTier, lowTier: neighborTier, kind };
      }
      if (drop < -0.5) {
        const outwardFacing = CARDINAL.find(item => item.dx === -direction.dx && item.dy === -direction.dy)?.facing || 'any'; // Low-side cell still inherits the face direction pointing away from the higher neighbor.
        if (requestedFacing !== 'any' && outwardFacing !== requestedFacing) continue;
        const inverseDrop = -drop;
        if (!best || inverseDrop > best.drop) best = { drop: inverseDrop, facing: outwardFacing, highTier: neighborTier, lowTier: selfTier, kind };
      }
    }
    return best;
  }

  function terrainMatches(context, c, r, terrain) {
    const tile = tileRecord(context.root, c, r); // Root tile metadata defines generated terrain type and object occupancy.
    if (!tile) return false;
    const tier = tileTier(context, c, r); // Resolved numeric tier handles plateau submaps correctly.
    const water = waterKind(tile); // Water classifier is shared by water/river/stream constraints.
    switch (terrain) {
      case 'any': return true;
      case 'water': return !!water;
      case 'river': return tile.type === 'river';
      case 'stream': return tile.type === 'stream';
      case 'plateau': return tier > 0.05 || !!tile.plateau;
      case 'plateauCliff': return !!cliffInfo(context, c, r, 'plateau');
      case 'boundaryCliff': return !!cliffInfo(context, c, r, 'boundary');
      case 'ground': return tier <= 0.05 && !water;
      case 'free': return !water && tile.type !== 'ramp' && !tileGeneratedId(tile);
      default: return false;
    }
  }

  function facingMatches(context, c, r, facing, terrain = 'any') {
    if (!facing || facing === 'any') return true;
    const requestedKind = terrain === 'plateauCliff' ? 'plateau' : terrain === 'boundaryCliff' ? 'boundary' : 'any'; // Facing must be read from the same cliff class that satisfied the terrain rule.
    return !!cliffInfo(context, c, r, requestedKind, facing); // A corner may expose two equal faces, so ask for the authored direction instead of trusting one arbitrary dominant edge.
  }

  function heightMatches(rule, hostTier, localeFloorTier) {
    const height = rule?.height || { mode: 'any' }; // Normalized rule is compared either absolutely or relative to the selected locale floor.
    if (height.mode === 'any') return true;
    const value = height.mode === 'relativeRange' ? hostTier - localeFloorTier : hostTier; // Relative range lets caves ask for “plateau N tiers above my floor.”
    if (height.min != null && value < height.min - 0.001) return false;
    if (height.max != null && value > height.max + 0.001) return false;
    return true;
  }

  function constraintMatch(context, worldC, worldR, rule, localeFloorTier) {
    const terrain = terrainMatches(context, worldC, worldR, rule.terrain); // Terrain class match is the first/cheapest constraint gate.
    const facing = terrain && facingMatches(context, worldC, worldR, rule.facing, rule.terrain); // Facing is resolved inside the same plateau-vs-boundary cliff class as the terrain match.
    const hostTier = tileTier(context, worldC, worldR); // Resolved host tier is returned for diagnostics and embedded carve tests.
    const height = facing && heightMatches(rule, hostTier, localeFloorTier); // Height range is evaluated only after terrain/facing succeeded.
    return { matched: !!(terrain && facing && height), terrain, facing, height, hostTier };
  }

  function ordinaryFootprintCells(compiled) {
    const output = []; // Footprint cells not marked embedded establish the locale's own walkable floor tier.
    for (const cell of compiled.tiles.values()) if (!compiled.embedded.has(sourceKey(cell.c, cell.r))) output.push(cell);
    return output;
  }

  function requiredCliffFloor(context, compiled, anchorC, anchorR) {
    const lowTiers = []; // Required cliff faces can define the locale floor from the immediately adjacent low side, regardless of whether that low side is ground or another mesa.
    for (const cell of compiled.probes.values()) {
      const rule = cell.value;
      if (rule.strength !== 'required' || (rule.terrain !== 'plateauCliff' && rule.terrain !== 'boundaryCliff')) continue;
      const requestedKind = rule.terrain === 'boundaryCliff' ? 'boundary' : 'plateau';
      const info = cliffInfo(context, anchorC + cell.c, anchorR + cell.r, requestedKind, rule.facing || 'any');
      if (info) lowTiers.push(info.lowTier);
    }
    if (!lowTiers.length) return null;
    const min = Math.min(...lowTiers);
    const max = Math.max(...lowTiers);
    if (max - min > 0.05) return { error: `required cliff probes disagree on lower tier (spread ${(max - min).toFixed(2)})` };
    return { tier: lowTiers[0], source: 'requiredCliffLowSide' };
  }

  function chooseLocaleFloor(context, compiled, anchorC, anchorR) {
    const ordinary = ordinaryFootprintCells(compiled); // Non-embedded cells represent the approach/interior floor rather than host mass being carved away.
    const sample = ordinary.length ? ordinary : [...compiled.tiles.values()];
    const tiers = sample.map(cell => tileTier(context, anchorC + cell.c, anchorR + cell.r)); // Host tiers under floor cells determine the stamped locale's floor.
    const floorMode = compiled.locale.placement?.floorMode === 'nextLowerCliffTier' ? 'nextLowerCliffTier' : 'footprint';
    const cliffFloor = floorMode === 'nextLowerCliffTier' ? requiredCliffFloor(context, compiled, anchorC, anchorR) : null;
    if (floorMode === 'nextLowerCliffTier' && !cliffFloor) return { tier: 0, spread: 0, mismatch: Infinity, groupId: null, error: 'no required cliff face available to derive locale floor' };
    if (cliffFloor?.error) return { tier: 0, spread: 0, mismatch: Infinity, groupId: null, error: cliffFloor.error };
    if (!tiers.length) return { tier: cliffFloor?.tier || 0, spread: 0, mismatch: 0, groupId: null, source: cliffFloor?.source || 'footprint' };
    const counts = new Map(); // Rounded tier frequency selects a stable floor in mildly noisy/ramp-adjacent terrain.
    for (const tier of tiers) {
      const key = Number(tier.toFixed(2));
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    let floorTier = tiers[0]; // Most common host tier becomes locale floor unless the placement explicitly derives it from the low side of a required cliff.
    let floorCount = -1;
    for (const [tier, count] of counts) if (count > floorCount) { floorCount = count; floorTier = Number(tier); }
    if (cliffFloor) floorTier = Number(cliffFloor.tier);
    const minTier = Math.min(...tiers); // Tier spread enforces legacy-like flatness on the ordinary footprint when requested.
    const maxTier = Math.max(...tiers);
    const mismatch = Math.max(...tiers.map(tier => Math.abs(tier - floorTier))); // Derived floors must actually be occupied by the ordinary locale footprint, not merely sit below an unrelated shelf.
    let groupId = null; // Matching plateau group lets a raised-floor cave carve into a higher mesa while staying on its lower shelf.
    for (const cell of sample) {
      const worldC = anchorC + cell.c;
      const worldR = anchorR + cell.r;
      const tile = tileRecord(context.root, worldC, worldR);
      if (tile?.plateau && Math.abs(tileTier(context, worldC, worldR) - floorTier) <= 0.05) { groupId = tile.plateau; break; }
    }
    return { tier: floorTier, spread: maxTier - minTier, mismatch, groupId, source: cliffFloor?.source || 'footprint' };
  }

  function objectBlockingReason(tile) {
    const type = tileGeneratedType(tile); // Generated object type decides whether terrain-aware placement may clear the occupant.
    if (!type) return null;
    if (CLEARABLE_GENERATED_TYPES.has(type)) return tileGeneratedId(tile) ? null : `unidentified generated ${type}`; // Never cover part of an object whose remaining footprint cannot be removed.
    if (HARD_BLOCKING_TYPES.has(type)) return `occupied by ${type}`;
    return `occupied by generated ${type}`;
  }

  const localTileCanCoverHost=placementRules.canCoverExportedTerrain; // Shared path/ramp/water protection.

  function inSameEntrySector(context, anchorC, anchorR, compiled) {
    const entry = context.workspace?.entry; // Generated entry defines the 3x3 sector used by sameSectorAsEntry.
    if (!entry) return true;
    const placement = compiled.locale.placement || {};
    if (!placement.sameSectorAsEntry) return true;
    const centerC = anchorC + (compiled.footprint.minC + compiled.footprint.maxC + 1) * 0.5; // Locale footprint center is compared to entry sector, matching old placement intent.
    const centerR = anchorR + (compiled.footprint.minR + compiled.footprint.maxR + 1) * 0.5;
    const sectorW = context.root.cols / 3;
    const sectorH = context.root.rows / 3;
    return Math.floor(centerC / sectorW) === clamp(Math.floor(entry.col / sectorW), 0, 2)
      && Math.floor(centerR / sectorH) === clamp(Math.floor(entry.row / sectorH), 0, 2);
  }

  function evaluateCandidate(context, compiled, anchorC, anchorR) {
    const placement = compiled.locale.placement || {}; // Locale placement settings still apply around new environmental constraints.
    if (!inSameEntrySector(context, anchorC, anchorR, compiled)) return { ok: false, reason: 'outside entry sector' };

    // Cheap pre-gate: a required probe's terrain class and facing do not
    // depend on the candidate floor, so check them before the full-footprint
    // floor scan. Most anchors are not on a matching cliff at all, and this
    // rejects them without touching every footprint cell (same outcome, far
    // less work -- several rotated ruin-entrance copies per zone rely on it).
    if (!compiled.requiredPregate) compiled.requiredPregate = [...compiled.probes.values()].filter(cell => cell.value.strength === 'required' && cell.value.terrain !== 'any');
    for (const cell of compiled.requiredPregate) {
      const worldC = anchorC + cell.c, worldR = anchorR + cell.r;
      if (!terrainMatches(context, worldC, worldR, cell.value.terrain) || !facingMatches(context, worldC, worldR, cell.value.facing, cell.value.terrain)) {
        return { ok: false, reason: `required ${cell.value.terrain} probe failed`, failAt: { c: worldC, r: worldR } };
      }
    }

    const floor = chooseLocaleFloor(context, compiled, anchorC, anchorR); // Candidate floor tier is needed before relative-height probes can be evaluated.
    if (floor.error) return { ok: false, reason: floor.error, floorTier: floor.tier };
    if (placement.requiresFlatGround !== false && floor.spread > 0.05) return { ok: false, reason: `ordinary footprint not flat (spread ${floor.spread.toFixed(2)})`, floorTier: floor.tier };
    if (placement.floorMode === 'nextLowerCliffTier' && floor.mismatch > 0.05) return { ok: false, reason: `ordinary footprint is not on the cliff's next lower tier (mismatch ${floor.mismatch.toFixed(2)})`, floorTier: floor.tier };

    const entry = context.workspace?.entry; // Entry distance rule is measured in final exported tiles.
    const minDistance = Math.max(0, Number(placement.minDistanceFromEntry) || 0) * compiled.scale;
    if (entry && minDistance > 0) {
      const centerC = anchorC + (compiled.footprint.minC + compiled.footprint.maxC + 1) * 0.5;
      const centerR = anchorR + (compiled.footprint.minR + compiled.footprint.maxR + 1) * 0.5;
      if (Math.hypot(centerC - entry.col, centerR - entry.row) < minDistance) return { ok: false, reason: 'too close to zone entry', floorTier: floor.tier };
    }

    const footprintDiagnostics = []; // Per-cell host details are kept for the wilderness preview overlay/debugger.
    for (const cell of compiled.tiles.values()) {
      const worldC = anchorC + cell.c;
      const worldR = anchorR + cell.r;
      const host = tileRecord(context.root, worldC, worldR);
      if (!host) return { ok: false, reason: 'footprint out of bounds', floorTier: floor.tier };
      if (context.claimed?.has(sourceKey(worldC, worldR))) return { ok: false, reason: 'occupied by an earlier terrain-aware locale', floorTier: floor.tier, failAt: { c: worldC, r: worldR } }; // Painted locale tiles read as plain ground, so same-facing ruin copies would otherwise stack on one cliff.
      const blocking = objectBlockingReason(host);
      if (blocking) return { ok: false, reason: blocking, floorTier: floor.tier, failAt: { c: worldC, r: worldR } };
      if (!localTileCanCoverHost(cell.value.type, host) && !compiled.embedded.has(sourceKey(cell.c, cell.r))) {
        return { ok: false, reason: `footprint would overwrite ${host.type}`, floorTier: floor.tier, failAt: { c: worldC, r: worldR } };
      }
      footprintDiagnostics.push({ c: worldC, r: worldR, hostTier: tileTier(context, worldC, worldR), localType: cell.value.type });
    }

    let score = 0; // Preferred probes accumulate score; required/avoid probes remain hard gates.
    const probeDiagnostics = [];
    for (const cell of compiled.probes.values()) {
      const worldC = anchorC + cell.c;
      const worldR = anchorR + cell.r;
      const match = constraintMatch(context, worldC, worldR, cell.value, floor.tier);
      const diagnostic = { c: worldC, r: worldR, sourceC: cell.sourceC, sourceR: cell.sourceR, rule: cell.value, ...match };
      probeDiagnostics.push(diagnostic);
      if (cell.value.strength === 'required' && !match.matched) return { ok: false, reason: `required ${cell.value.terrain} probe failed`, floorTier: floor.tier, failAt: { c: worldC, r: worldR }, probes: probeDiagnostics };
      if (cell.value.strength === 'avoid' && match.matched) return { ok: false, reason: `avoid ${cell.value.terrain} probe matched`, floorTier: floor.tier, failAt: { c: worldC, r: worldR }, probes: probeDiagnostics };
      if (cell.value.strength === 'preferred') score += match.matched ? cell.value.weight : -cell.value.weight * 0.25;
    }

    const embeddedDiagnostics = [];
    for (const cell of compiled.embedded.values()) {
      const worldC = anchorC + cell.c;
      const worldR = anchorR + cell.r;
      const match = constraintMatch(context, worldC, worldR, cell.value, floor.tier);
      const diagnostic = { c: worldC, r: worldR, sourceC: cell.sourceC, sourceR: cell.sourceR, rule: cell.value, ...match };
      embeddedDiagnostics.push(diagnostic);
      if (!match.matched) return { ok: false, reason: `embedded ${cell.value.terrain} host failed`, floorTier: floor.tier, failAt: { c: worldC, r: worldR }, probes: probeDiagnostics, embedded: embeddedDiagnostics };
      if (cell.value.carveToLocaleFloor && match.hostTier <= floor.tier + 0.05) {
        return { ok: false, reason: 'embedded carve host is not above locale floor', floorTier: floor.tier, failAt: { c: worldC, r: worldR }, probes: probeDiagnostics, embedded: embeddedDiagnostics };
      }
    }

    const clearance = Math.max(0, Math.round(Number(placement.clearanceTiles) || 0)) * compiled.scale; // Final-grid clearance mirrors the generator's density expansion.
    if (clearance > 0) {
      const x0 = anchorC + compiled.footprint.minC - clearance;
      const y0 = anchorR + compiled.footprint.minR - clearance;
      const x1 = anchorC + compiled.footprint.maxC + clearance;
      const y1 = anchorR + compiled.footprint.maxR + clearance;
      for (let r = y0; r <= y1; r++) {
        for (let c = x0; c <= x1; c++) {
          if (c < 0 || r < 0 || c >= context.root.cols || r >= context.root.rows) return { ok: false, reason: 'clearance reaches map edge', floorTier: floor.tier };
          const localC = c - anchorC;
          const localR = r - anchorR;
          if (compiled.tiles.has(sourceKey(localC, localR))) continue;
          const host = tileRecord(context.root, c, r);
          const blocking = objectBlockingReason(host);
          if (blocking) return { ok: false, reason: `clearance ${blocking}`, floorTier: floor.tier, failAt: { c, r } };
        }
      }
    }

    return { ok: true, score, floorTier: floor.tier, floorGroupId: floor.groupId, probes: probeDiagnostics, embedded: embeddedDiagnostics, footprint: footprintDiagnostics };
  }

  function hashText(text) {
    let hash = 2166136261; // FNV-1a hash provides deterministic tie-breaking without reaching into the generator's private RNG.
    for (const char of String(text)) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619); }
    return hash >>> 0;
  }

  function candidateTie(seed, localeId, c, r) {
    return hashText(`${seed}|${localeId}|${c}|${r}`) / 4294967296; // Stable fractional noise keeps equally valid placements distributed between Tothal Shift seeds.
  }


  function isolationField(context) {
    const root = context.root; // Exported final-grid tiles and objects supply the one-time population scan.
    const stride = root.cols + 1; // Summed-area stride makes neighborhood density queries constant-time during cliff search.
    const density = new Float64Array(stride * (root.rows + 1)); // Weighted occupied-cell prefix sums used to rank equally remote legal cave sites.
    const priority = []; // Entry, Garanki's home, and any camps already stamped are the primary separation targets.
    const landmarks = []; // Other major sites break ties away from populated portions of the map.
    const addPoint = (target, c, r) => {
      if (Number.isFinite(Number(c)) && Number.isFinite(Number(r)) && c != null && r != null)
        target.push({ c: Number(c), r: Number(r) });
    };
    addPoint(priority, context.workspace?.entry?.col ?? context.workspace?.entry?.x, context.workspace?.entry?.row ?? context.workspace?.entry?.y);
    for (const inst of context.workspace?.localeInstances || []) {
      const c = inst.x ?? inst.col, r = inst.y ?? inst.row; // Generated locale coordinates, including the Researcher's Tent, are already final-grid.
      if (inst.localeId === 'locale_researchers_tent' || /garanki/i.test(String(inst.name || ''))) addPoint(priority, c, r);
      else addPoint(landmarks, c, r);
    }
    const significant = new Set(['structure', 'caveOpening', 'secretCaveOpening', 'animalDen', 'rootTotem', 'ruinEntrance', 'statue']); // Distinctive generated landmarks, not flora, matter to overall seclusion.
    for (const obj of context.workspace?.objects || []) {
      const c = Number(obj?.x) + (Number(obj?.w) || 0) * 0.5;
      const r = Number(obj?.y) + (Number(obj?.h) || 0) * 0.5; // Site center, rather than its corner, is the distance reference.
      if (!Number.isFinite(c) || !Number.isFinite(r)) continue;
      if (/camp/i.test(String(obj?.type || '') + String(obj?.localeMeta?.name || '') + String(obj?.label || ''))) addPoint(priority, c, r);
      else if (significant.has(obj.type)) addPoint(landmarks, c, r);
    }
    for (let row = 0; row < root.rows; row++) {
      let rowSum = 0; // Incremental horizontal sum for the O(cols*rows) integral-image build.
      for (let col = 0; col < root.cols; col++) {
        const tile = root.tiles?.[sourceKey(col, row)];
        const type = tile?.generatedObjectType;
        rowSum += type ? (significant.has(type) ? 4 : 1) : 0;
        density[(row + 1) * stride + col + 1] = density[row * stride + col + 1] + rowSum;
      }
    }
    return { priority, landmarks, density, stride, cols: root.cols, rows: root.rows };
  }

  function isolationRank(field, compiled, anchorC, anchorR) {
    const c = anchorC + (compiled.footprint.minC + compiled.footprint.maxC + 1) * 0.5;
    const r = anchorR + (compiled.footprint.minR + compiled.footprint.maxR + 1) * 0.5; // Cave footprint center, including its cliff face.
    const nearestDistance = sources => sources.length
      ? Math.min(...sources.map(point => Math.hypot(c - point.c, r - point.r)))
      : Math.hypot(field.cols, field.rows);
    const radius = 16; // One wilderness chunk on each side defines local population density.
    const x0 = Math.max(0, Math.floor(c - radius)), y0 = Math.max(0, Math.floor(r - radius));
    const x1 = Math.min(field.cols, Math.ceil(c + radius)), y1 = Math.min(field.rows, Math.ceil(r + radius));
    const d = field.density, stride = field.stride;
    const occupiedWeight = d[y1 * stride + x1] - d[y0 * stride + x1] - d[y1 * stride + x0] + d[y0 * stride + x0];
    return {
      priorityDistance: nearestDistance(field.priority),
      occupiedWeight,
      landmarkDistance: nearestDistance(field.landmarks),
    };
  }

  function preferIsolatedSite(candidate, best) {
    if (!best) return true;
    const left = candidate.isolation, right = best.isolation; // Lexicographic ranking guarantees strongest separation before population tie-breaks.
    if (Math.abs(left.priorityDistance - right.priorityDistance) > 0.001) return left.priorityDistance > right.priorityDistance;
    if (left.occupiedWeight !== right.occupiedWeight) return left.occupiedWeight < right.occupiedWeight;
    if (Math.abs(left.landmarkDistance - right.landmarkDistance) > 0.001) return left.landmarkDistance > right.landmarkDistance;
    return candidate.score > best.score + 1e-9 || (Math.abs(candidate.score - best.score) <= 1e-9 && candidate.tie > best.tie);
  }

  function seclusionScorer() {
    // The browser loads the shared scorer before locale placement; Node tests
    // use the same module instead of duplicating the LOS rules.
    if (typeof globalThis !== 'undefined' && globalThis.WildernessSeclusion) return globalThis.WildernessSeclusion;
    if (typeof require === 'function') return require('./wilderness-seclusion.js');
    return null;
  }

  function localeSeclusionOptions(context) {
    const root = context.root; // The exported Shift terrain is authoritative for every probe.
    return {
      cols: root.cols, rows: root.rows,
      getTile: (c, r) => tileRecord(root, c, r),
      canStand: tile => !!tile && !placementRules.waterwayKind(tile)
        && !['rock', 'wall', 'ramp'].includes(tile.type)
        && !tile.incline && !isBoundaryCliffTile(tile)
        && !HARD_BLOCKING_TYPES.has(tileGeneratedType(tile)),
      blocksSight: tile => !!tile && (tile.incline || isBoundaryCliffTile(tile)
        || ['rock', 'wall'].includes(tile.type)
        || HARD_BLOCKING_TYPES.has(tileGeneratedType(tile))
        || tileGeneratedType(tile) === 'copse'),
      elevation: tile => {
        const ramp = Number(tile?.rampElevation); // Explicit sloped surface height, if authored.
        if (Number.isFinite(ramp)) return ramp;
        return Number(context.plateauElev.get(tile?.plateau)) || 0; // Actual raised plateau tiers occlude sight.
      },
    };
  }

  function findCandidate(context, compiled, options = {}) {
    const rejected = []; // Small capped sample is exported for preview diagnostics without bloating workspaces.
    const maxRejected = Math.max(0, Number(options.maxRejectedDiagnostics) || 48);
    let best = null; // Highest authored-probe score wins normally; isolated locales instead use the least-populated remoteness rank.
    const placement = compiled.locale.placement || {}; // Opt-outs preserve authored landmarks and entry-adjacent story stages.
    const secret = (placement.preferSeclusion === true || ['ruin_entrance', 'great_fey_shrine', 'story_poi'].includes(compiled.locale.category))
      && !placement.sameSectorAsEntry && !placement.alwaysVisibleOnMap && !placement.preferIsolation
      && placement.preferSeclusion !== false;
    const scorer = secret ? seclusionScorer() : null; // Bounded LOS is generation-only, never a per-frame calculation.
    const sightCandidates = []; // Seed-spread legal anchors from which a bounded LOS pass chooses hidden destinations.
    const MAX_SIGHT_CANDIDATES = 40; // Per-locale ray budget, even on large or many-cliff maps.
    const isolation = compiled.locale.placement?.preferIsolation ? (context.isolation || (context.isolation = isolationField(context))) : null; // Built once for the late cave search, never per candidate.
    let tested = 0;
    let valid = 0;
    const placed = [...(context.workspace.runtimeClearings || []),
      ...(context.workspace.localeInstances || []).flatMap(instance => footprintPolicy.localePlacementBoxes(instance).slice(0, 1))];
    const spreadAt = (anchorC, anchorR) => !placed.length ? 0 : placementRules.gapToNearest({
      x: anchorC + compiled.footprint.minC, y: anchorR + compiled.footprint.minR,
      w: compiled.footprint.maxC - compiled.footprint.minC + 1, h: compiled.footprint.maxR - compiled.footprint.minR + 1 }, placed);
    const step = Math.max(1, compiled.scale); // Source-tile alignment preserves the same grid phase as legacy pre-density locale stamping.
    const minAnchorC = -compiled.bounds.minC;
    const minAnchorR = -compiled.bounds.minR;
    const maxAnchorC = context.root.cols - 1 - compiled.bounds.maxC;
    const maxAnchorR = context.root.rows - 1 - compiled.bounds.maxR;
    for (let anchorR = minAnchorR; anchorR <= maxAnchorR; anchorR += step) {
      for (let anchorC = minAnchorC; anchorC <= maxAnchorC; anchorC += step) {
        tested++;
        const result = evaluateCandidate(context, compiled, anchorC, anchorR);
        if (!result.ok) {
          if (rejected.length < maxRejected) rejected.push({ anchorC, anchorR, reason: result.reason, floorTier: result.floorTier ?? null, failAt: result.failAt || null, probes: result.probes || [], embedded: result.embedded || [] });
          continue;
        }
        valid++;
        const tie = candidateTie(context.seed, compiled.locale.id, anchorC, anchorR);
        const ranked = { anchorC, anchorR, tie, spread: spreadAt(anchorC, anchorR), ...result };
        if (isolation) ranked.isolation = isolationRank(isolation, compiled, anchorC, anchorR);
        if (scorer) {
          // Keep the 40 largest seeded tie values, not the first 40 scan-order
          // hits. Every legal region gets a chance without computing LOS per cell.
          if (sightCandidates.length < MAX_SIGHT_CANDIDATES) sightCandidates.push(ranked);
          else {
            let lowest = 0; // Index of the least-preferred deterministic sample.
            for (let index = 1; index < sightCandidates.length; index++)
              if (sightCandidates[index].tie < sightCandidates[lowest].tie) lowest = index;
            if (ranked.tie > sightCandidates[lowest].tie) sightCandidates[lowest] = ranked;
          }
        }
        if (isolation ? preferIsolatedSite(ranked, best) : (!best || ranked.score > best.score + 1e-9 || (Math.abs(ranked.score - best.score) <= 1e-9
            && (ranked.spread > best.spread || (ranked.spread === best.spread && ranked.tie > best.tie))))) best = ranked;
      }
    }
    if (scorer && sightCandidates.length) {
      // The strongest terrain-rule match is always considered, so adding
      // seclusion can never discard the only excellent legal footprint.
      if (best && !sightCandidates.includes(best)) sightCandidates.push(best);
      const sightOptions = localeSeclusionOptions(context); // One shared probe adapter for all finalists.
      let selected = null; // Highest visibility-adjusted score among valid authored-site candidates.
      for (const candidate of sightCandidates) {
        const connector = compiled.locale.connectors?.[0]; // Sample the discoverable entrance rather than an embedded cliff's solid center.
        const c = candidate.anchorC + (connector?.col != null ? Number(connector.col) : (compiled.footprint.minC + compiled.footprint.maxC) * .5) * compiled.scale;
        const r = candidate.anchorR + (connector?.row != null ? Number(connector.row) : (compiled.footprint.minR + compiled.footprint.maxR) * .5) * compiled.scale;
        candidate.visibility = scorer.sampleVisibility(sightOptions, c, r);
        candidate.discoveryScore = candidate.score + candidate.visibility.concealmentScore * 12
          + Math.min(candidate.visibility.nearbyObserverCount, 3) * .1 + candidate.tie * .15 + Math.min(candidate.spread, 60) * .1;
        if (!selected || candidate.discoveryScore > selected.discoveryScore) selected = candidate;
      }
      best = selected;
    }
    return { best, rejected, tested, valid };
  }

  function clearGeneratedObject(context, objectId) {
    if (!objectId) return;
    footprintPolicy.clearExportedObjects(context.workspace, [objectId]); // One identity clears all root/plateau tiles, visual metadata, and exported object records.
  }

  function clearNativeTreeCircle(context, col, row, radius) {
    const removedIds = new Set(); // Used to remove a native tree's generated object and all of its footprint tiles together.
    let cleared = 0;
    for (let r = Math.floor(row - radius); r <= Math.ceil(row + radius); r++) {
      for (let c = Math.floor(col - radius); c <= Math.ceil(col + radius); c++) {
        if (Math.hypot(c - col, r - row) > radius || context.claimed?.has(sourceKey(c, r))) continue;
        const tile = tileRecord(context.root, c, r);
        if (!tile) continue;
        const kind = tileGeneratedType(tile);
        if (!(kind === 'copse' || kind === 'tree' || (tile.type === 'shrub' && tile.floraKind === 'copse'))) continue;
        if (tileGeneratedId(tile)) removedIds.add(tileGeneratedId(tile));
        tile.type = 'grass';
        delete tile.floraKind; delete tile.generatedObjectId; delete tile.generatedObjectType;
        cleared++;
      }
    }
    if (removedIds.size) footprintPolicy.clearExportedObjects(context.workspace, removedIds); // Restore every tile of each canopy, including plateau copies outside the radius.
    return cleared;
  }

  function blossomTreeCenter(compiled, selected) {
    const object = compiled.locale?.objects?.find(entry => entry.key === 'blossom-tree'); // The stamped trunk, not the authored locale origin, owns the clue-distance constraint.
    return object ? {
      col: selected.anchorC + (Number(object.col) || 0) * compiled.scale,
      row: selected.anchorR + (Number(object.row) || 0) * compiled.scale
    } : null;
  }

  function clearBlossomOverlappingTrees(context, compiled, selected) {
    if (!compiled.locale?.festivalBlossom) return 0;
    const center = blossomTreeCenter(compiled, selected);
    return center ? clearNativeTreeCircle(context, center.col, center.row, 6) : 0; // No ordinary canopy may grow through the permanent story tree.
  }

  function chooseBlossomStartLandmark(context, compiled, selected) {
    if (!compiled.locale?.festivalBlossom) return null;
    const center = blossomTreeCenter(compiled, selected);
    if (!center) return null;
    const targetTier = tileTier(context, Math.round(center.col), Math.round(center.row)); // The first landmark should be on the blossom's reachable elevation.
    const ownFloor = { footprint: { x: selected.anchorC + compiled.footprint.minC, y: selected.anchorR + compiled.footprint.minR,
      w: compiled.footprint.maxC - compiled.footprint.minC + 1, h: compiled.footprint.maxR - compiled.footprint.minR + 1 } }; // Patterned clue boulders must not appear inside their own large authored festival clearing.
    let best = null; // One bounded generation-time search replaces an existing tree when available.
    for (let r = Math.floor(center.row - 18); r <= Math.ceil(center.row + 18); r++) {
      for (let c = Math.floor(center.col - 18); c <= Math.ceil(center.col + 18); c++) {
        const distance = Math.hypot(c - center.col, r - center.row);
        if (distance < 7 || distance > 18 || context.claimed?.has(sourceKey(c, r))) continue;
        if (footprintPolicy.localeBlocksSite(ownFloor, c, r, 1)) continue; // Only reachable ground outside the painted festival footprint can hold the permanent stone.
        const tile = tileRecord(context.root, c, r);
        if (!tile || tile.water || tile.path || tile.incline || tile.ramp || tile.mapBoundary || tile.skipFloor
            || tile.borderEscarpment || tile.distantBoundaryLandscape) continue;
        const kind = tileGeneratedType(tile);
        const nativeTree = kind === 'copse' || kind === 'tree' || (tile.type === 'shrub' && tile.floraKind === 'copse');
        if (!nativeTree && (!['grass', 'weeds'].includes(tile.type) || kind)) continue;
        if (Math.abs(tileTier(context, c, r) - targetTier) > 0.05) continue;
        if ((context.workspace.localeInstances || []).some(other =>
          Math.hypot(c - Number(other.x ?? other.col), r - Number(other.y ?? other.row)) < 7
          || footprintPolicy.localeBlocksSite(other, c, r, 1))) continue; // Other locales' full painted footprints are reserved, even far from their anchors.
        if ((context.workspace.rootTotems || []).some(other => Math.hypot(c - Number(other.x ?? other.col), r - Number(other.y ?? other.row)) < 4)) continue;
        if ((context.workspace.localeInstances || []).some(other => other.blossomStartLandmark &&
          Math.hypot(c - other.blossomStartLandmark.col, r - other.blossomStartLandmark.row) < 5)) continue; // Distinct patterned debris cannot overlap another blossom's reserved physical marker.
        const steps = Math.ceil(distance); // Reject a direct opening leg cut by a river, canyon, cliff, or unwalkable boundary.
        let connected = true;
        for (let step = 1; step < steps; step++) {
          const from = tileRecord(context.root,
            Math.round(center.col + (c - center.col) * step / steps),
            Math.round(center.row + (r - center.row) * step / steps));
          if (!from || placementRules.waterwayKind(from) || from.water || from.skipFloor || from.borderEscarpment
              || from.distantBoundaryLandscape || from.mapBoundary
              || Math.abs(tileTier(context,
                Math.round(center.col + (c - center.col) * step / steps),
                Math.round(center.row + (r - center.row) * step / steps)) - targetTier) > 0.05) {
            connected = false; break;
          }
        }
        if (!connected) continue;
        const score = (nativeTree ? 0 : 100) + Math.abs(distance - 11) * 3
          + candidateTie(context.seed, compiled.locale.id, c, r) * 2; // Native-tree replacement wins over a clear-ground fallback.
        if (!best || score < best.score) best = { col: c, row: r, replacedTree: nativeTree, score };
      }
    }
    return best ? { col: best.col, row: best.row, replacedTree: best.replacedTree } : null;
  }

  function clearClearableObjectsUnderFootprint(context, compiled, anchorC, anchorR) {
    const ids = new Set(); // Whole generated objects are removed when any of their overlay tiles intersect the locale footprint.
    for (const cell of compiled.tiles.values()) {
      const tile = tileRecord(context.root, anchorC + cell.c, anchorR + cell.r);
      const type = tileGeneratedType(tile);
      if (type && CLEARABLE_GENERATED_TYPES.has(type) && tileGeneratedId(tile)) ids.add(tileGeneratedId(tile));
    }
    if (ids.size) footprintPolicy.clearExportedObjects(context.workspace, ids); // Batch the root and child submap scan once per locale, not once per tree or rock.
    return [...ids];
  }

  function removePlateauCell(context, groupId, worldC, worldR) {
    if (!groupId) return;
    const submap = context.plateauMaps.get(groupId); // Plateau submap owns the mesa mask that TerrainPreview converts into visible cliff geometry.
    if (!submap) return;
    const localC = worldC - (Number(submap.anchorC) || 0);
    const localR = worldR - (Number(submap.anchorR) || 0);
    if (localC < 0 || localR < 0 || localC >= submap.cols || localR >= submap.rows) return;
    delete submap.tiles?.[sourceKey(localC, localR)];
  }

  function addPlateauCell(context, groupId, worldC, worldR, type) {
    if (!groupId) return;
    const submap = context.plateauMaps.get(groupId); // Raised locale floors need their carved cell copied into the lower plateau's own mask.
    if (!submap) return;
    const localC = worldC - (Number(submap.anchorC) || 0);
    const localR = worldR - (Number(submap.anchorR) || 0);
    if (localC < 0 || localR < 0 || localC >= submap.cols || localR >= submap.rows) return;
    submap.tiles = submap.tiles || {};
    submap.tiles[sourceKey(localC, localR)] = { type: type || 'grass', crop: '' };
  }

  function paintLocaleTile(context, compiled, selected, cell) {
    const worldC = selected.anchorC + cell.c;
    const worldR = selected.anchorR + cell.r;
    const rootTile = tileRecord(context.root, worldC, worldR);
    if (!rootTile) return;
    const embedded = compiled.embedded.get(sourceKey(cell.c, cell.r)); // Embedded metadata decides whether existing mesa volume is preserved or carved away.
    const oldGroupId = rootTile.plateau || null;
    if (embedded?.value?.carveToLocaleFloor) {
      removePlateauCell(context, oldGroupId, worldC, worldR);
      delete rootTile.plateau;
      delete rootTile.rampElevation;
      delete rootTile.navRamp;
      delete rootTile.navRampId;
      delete rootTile.navRampProgress;
      if (selected.floorGroupId) {
        rootTile.plateau = selected.floorGroupId;
        addPlateauCell(context, selected.floorGroupId, worldC, worldR, cell.value.type);
      }
    } else if (compiled.locale.placement?.groundOnly) {
      removePlateauCell(context, oldGroupId, worldC, worldR);
      delete rootTile.plateau;
      delete rootTile.rampElevation;
    }
    rootTile.type = cell.value.type || 'grass';
    rootTile.crop = rootTile.crop || '';
  }

  function scaledPoint(anchorC, anchorR, scale, point) {
    return {
      ...point,
      x: anchorC + (Number(point?.col) || 0) * scale,
      y: anchorR + (Number(point?.row) || 0) * scale,
    }; // Authored local point converted into final exported wilderness coordinates.
  }

  function scaledObjectCollision(anchorC, anchorR, scale, object) {
    const collision = object?.collision;
    if (!collision || collision.mode === 'auto') return collision ? { mode:'auto' } : undefined;
    if (collision.mode === 'none' || collision.mode === 'footprint') return { mode:collision.mode };
    if (collision.mode !== 'custom') return undefined;
    const colOffset = Number(collision.colOffset) || 0;
    const rowOffset = Number(collision.rowOffset) || 0;
    return {
      mode:'custom',
      x: anchorC + ((Number(object.col) || 0) + colOffset) * scale,
      y: anchorR + ((Number(object.row) || 0) + rowOffset) * scale,
      w: Math.max(.1, Number(collision.w) || Number(object.w) || 1) * scale,
      h: Math.max(.1, Number(collision.h) || Number(object.h) || 1) * scale,
    };
  }

  function localeInstance(compiled, selected) {
    const locale = compiled.locale; // Original locale definition supplies runtime objects/connectors/NPC anchors.
    return {
      localeId: locale.id,
      name: locale.name,
      category: locale.category,
      subtleElevation: locale.placement?.subtleElevation ? JSON.parse(JSON.stringify(locale.placement.subtleElevation)) : undefined,
      x: selected.anchorC,
      y: selected.anchorR,
      col: selected.anchorC,
      row: selected.anchorR,
      fixed: false,
      terrainAware: true,
      footprint: { x: selected.anchorC + compiled.footprint.minC, y: selected.anchorR + compiled.footprint.minR, w: compiled.footprint.maxC - compiled.footprint.minC + 1, h: compiled.footprint.maxR - compiled.footprint.minR + 1 }, // Real authored floor bounds protect the whole locale from later scenery, not just its anchor.
      shiftGeneratedSecret: locale.placement?.shiftGeneratedSecret === true || (!locale.placement?.alwaysVisibleOnMap && locale.placement?.preferSeclusion !== false
        && (locale.placement?.preferSeclusion === true || ['ruin_entrance','great_fey_shrine'].includes(locale.category))
        && locale.id !== 'locale_banubu_shrine'), // A named event locale can opt into yearly map-marker rediscovery without requiring distant or secluded placement.
      seclusion: selected.visibility || null, // Mobile map diagnostics can inspect the selected Shift site's measured exposure.
      floorTier: selected.floorTier,
      alwaysVisible: !!locale.placement?.alwaysVisibleOnMap,
      interior: locale.interior ? JSON.parse(JSON.stringify(locale.interior)) : null, // Used by runtime diagnostics and the terrain-aware transition exporter without mutating authored locale data.
      connectors: (locale.connectors || []).map(connector => ({ ...scaledPoint(selected.anchorC, selected.anchorR, compiled.scale, connector), side: connector.side, label: connector.label })),
      npcAnchors: (locale.npcAnchors || []).map(anchor => ({ ...scaledPoint(selected.anchorC, selected.anchorR, compiled.scale, anchor), npcId: anchor.npcId, name: anchor.name, facing: anchor.facing })),
      objects: (locale.objects || []).map(object => ({
        id: object.id, kind: object.kind, key: object.key, label: object.label,
        wallMountId: object.wallMountId || undefined, // Locale Editor placeholder association survives stamping into unknown runtime cliff geometry.
        ...scaledPoint(selected.anchorC, selected.anchorR, compiled.scale, object),
        w: Math.max(1, Number(object.w) || 1) * compiled.scale,
        h: Math.max(1, Number(object.h) || 1) * compiled.scale,
        rot: object.rot || 0,
        visual: object.visual ? JSON.parse(JSON.stringify(object.visual)) : undefined,
        pieceFile: object.pieceFile || undefined,
        collision: scaledObjectCollision(selected.anchorC, selected.anchorR, compiled.scale, object),
        interactable: object.interactable ? { ...object.interactable } : undefined,
      })),
    };
  }

  function appendInteriorTransition(context, locale, instance) {
    const interior = locale?.interior; // Used to decide whether this terrain-aware locale links to a separate map.
    if (!interior?.targetMapId || !context?.root) return null;
    const connector = instance?.connectors?.[0] || null; // Used as the authored, already shifted/scaled entrance location for this locale.
    const structure = instance?.objects?.find(object => object?.kind === 'structure') || null; // Used only as a fallback when an older interior locale lacks connectors.
    const trigger = connector || structure || (Number.isFinite(instance?.x) && Number.isFinite(instance?.y) ? { x: instance.x, y: instance.y } : null); // Used as the final-grid transition tile.
    if (!trigger || !Number.isFinite(Number(trigger.x)) || !Number.isFinite(Number(trigger.y))) return null;
    const transitionId = `sp_locale_${locale.id}`; // Used to deduplicate placement retries and match legacy locale transition naming.
    const transition = { // Used by the ordinary wilderness transition loader after terrain-aware placement has finished.
      id: transitionId,
      label: interior.label || locale.name || 'Enter',
      col: Math.round(Number(trigger.x)),
      row: Math.round(Number(trigger.y)),
      targetMapId: interior.targetMapId,
      targetSpotId: interior.targetSpotId || '',
      generatedLocaleId: locale.id,
    };
    context.root.transitions = Array.isArray(context.root.transitions) ? context.root.transitions : [];
    const existingIndex = context.root.transitions.findIndex(entry => entry?.id === transitionId); // Used to make regeneration/replacement idempotent.
    if (existingIndex >= 0) context.root.transitions[existingIndex] = transition;
    else context.root.transitions.push(transition);
    return transition;
  }

  function compileTerrainFallbackLocale(locale) {
    const fallback = locale?.placement?.terrainFallback; // Used to opt individual authored locales into a narrower second-pass terrain search.
    if (fallback?.mode !== 'subset') return null;
    const anchorKeys = new Set(Array.isArray(fallback.terrainAnchors) ? fallback.terrainAnchors.map(String) : []); // Used to retain only fallback-approved terrain probes.
    const embeddedKeys = new Set(Array.isArray(fallback.embeddedTiles) ? fallback.embeddedTiles.map(String) : []); // Used to retain only fallback-approved embedded host checks.
    const terrainAnchors = {}; // Used as the fallback locale's reduced non-generating probe map.
    const embeddedTiles = {}; // Used as the fallback locale's reduced embedded-terrain requirement map.
    for (const key of anchorKeys) if (locale?.terrainAnchors?.[key]) terrainAnchors[key] = JSON.parse(JSON.stringify(locale.terrainAnchors[key]));
    for (const key of embeddedKeys) if (locale?.embeddedTiles?.[key]) embeddedTiles[key] = JSON.parse(JSON.stringify(locale.embeddedTiles[key]));
    if (!Object.keys(terrainAnchors).length && !Object.keys(embeddedTiles).length) return null;
    return { ...locale, terrainAnchors, embeddedTiles };
  }

  function placeOne(context, locale, options = {}) {
    const scale = Math.max(1, Number(options.scale) || inferGenerationScale(context.workspace, options.sourceWidth)); // Resolved density scale keeps authored dimensions consistent with legacy locale stamping.
    const compiled = compileLocale(locale, scale);
    if (!compiled) return { placed: false, diagnostic: { localeId: locale?.id || 'unknown', status: 'skipped', reason: 'no footprint cells', scale } };
    let search = findCandidate(context, compiled, options); // Used first for the exact authored terrain rules, then replaced only when an authored fallback succeeds.
    let fallbackDiagnostic = null; // Used by mobile/editor diagnostics to reveal when a locale needed its authored relaxed terrain pass.
    if (!search.best) {
      const strictSearch = search; // Used to preserve exact-rule counts when a fallback pass is attempted.
      const fallbackLocale = compileTerrainFallbackLocale(locale); // Used to derive the authored subset of constraints without hard-coding any locale id.
      const fallbackCompiled = fallbackLocale ? compileLocale(fallbackLocale, scale) : null; // Used to search the same full footprint under the reduced host-terrain checks.
      if (fallbackCompiled) {
        const fallbackSearch = findCandidate(context, fallbackCompiled, options); // Used as the second deterministic placement pass for an authored fixed locale.
        fallbackDiagnostic = {
          mode: locale.placement.terrainFallback.mode,
          strictTested: strictSearch.tested,
          strictValid: strictSearch.valid,
          fallbackTested: fallbackSearch.tested,
          fallbackValid: fallbackSearch.valid,
        };
        if (fallbackSearch.best) search = fallbackSearch;
        else {
          return { placed: false, diagnostic: { localeId: locale.id, name: locale.name, status: 'skipped', reason: 'no terrain-aware placement matched', scale, tested: strictSearch.tested + fallbackSearch.tested, valid: 0, rejected: fallbackSearch.rejected, fallback: fallbackDiagnostic } };
        }
      }
    }
    if (!search.best) {
      return { placed: false, diagnostic: { localeId: locale.id, name: locale.name, status: 'skipped', reason: 'no terrain-aware placement matched', scale, tested: search.tested, valid: search.valid, rejected: search.rejected } };
    }
    const clearedObjectIds = clearClearableObjectsUnderFootprint(context, compiled, search.best.anchorC, search.best.anchorR); // Clearable clutter is removed before tile metadata is overwritten.
    clearBlossomOverlappingTrees(context, compiled, search.best); // A permanent quest canopy cannot spawn inside the ordinary forest canopy.
    const blossomStartLandmark = chooseBlossomStartLandmark(context, compiled, search.best); // Saved beside the stamped tree; no waypoint or extra full-map pass.
    if (blossomStartLandmark?.replacedTree) clearNativeTreeCircle(context, blossomStartLandmark.col, blossomStartLandmark.row, 0); // Debris replaces, never overlaps, its original tree.
    context.claimed = context.claimed || new Set(); // Footprints and claimed clue sites prevent later terrain-aware locales from overwriting earlier placements.
    if (blossomStartLandmark) {
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const c = blossomStartLandmark.col + dc, r = blossomStartLandmark.row + dr; // One-tile clearance around each persistent boulder or authored pillar.
        if (tileRecord(context.root, c, r)) context.claimed.add(sourceKey(c, r)); // Later locale footprints cannot stamp over visible engraving.
      }
    }
    for (const cell of compiled.tiles.values()) paintLocaleTile(context, compiled, search.best, cell);
    for (const cell of compiled.tiles.values()) context.claimed.add(sourceKey(search.best.anchorC + cell.c, search.best.anchorR + cell.r));
    const instance = localeInstance(compiled, search.best); // Runtime consumes the same localeInstances shape used by legacy stamped locales.
    if (blossomStartLandmark) instance.blossomStartLandmark = blossomStartLandmark; // TothalZoneCache already persists complete locale instances.
    context.workspace.localeInstances = Array.isArray(context.workspace.localeInstances) ? context.workspace.localeInstances : [];
    context.workspace.localeInstances.push(instance);
    const interiorTransition = appendInteriorTransition(context, locale, instance); // Used to add the interior link after the base exporter has already finalized root.transitions.
    return {
      placed: true,
      instance,
      interiorTransition,
      diagnostic: {
        localeId: locale.id,
        name: locale.name,
        status: 'placed',
        scale,
        tested: search.tested,
        valid: search.valid,
        selected: {
          anchorC: search.best.anchorC,
          anchorR: search.best.anchorR,
          floorTier: search.best.floorTier,
          floorGroupId: search.best.floorGroupId || null,
          score: search.best.score,
          isolation: search.best.isolation || null, // Mobile/Wilderness Lab diagnostics reveal why the cave chose this site.
          seclusion: search.best.visibility || null, // Bounded LOS report for hidden Shift-generated locales.
          probes: search.best.probes || [],
          embedded: search.best.embedded || [],
          footprint: search.best.footprint || [],
        },
        rejected: search.rejected,
        fallback: fallbackDiagnostic,
        clearedObjectIds,
        ...(blossomStartLandmark ? { blossomStartLandmark } : {}), // Wilderness Lab and mobile placement diagnostics show the short, reachable opening anchor.
      },
    };
  }

  function placeTerrainAwareLocales(workspace, locales, options = {}) {
    const root = rootMap(workspace); // Root exported map is the terrain scan/stamp surface.
    if (!root) return workspace;
    const context = {
      workspace,
      root,
      plateauMaps: plateauMaps(workspace),
      plateauElev: plateauElevations(workspace),
      seed: String(options.seed || root.generatedFrom?.seed || workspace.generatedAt || 'terrain-locale'),
    }; // Shared placement context avoids rebuilding plateau lookup maps for every locale.
    const diagnostics = []; // Workspace diagnostics power the Wilderness Lab overlay and mobile-visible debugging.
    // Camp and fort ground set aside by the generator is already spoken for.
    context.claimed = new Set();
    for (const key of workspace.roadReserve || []) { // The road corridor the generator kept clear (js/wilderness-roads.js).
      const [c, r] = key.split(',').map(Number);
      context.claimed.add(sourceKey(c, r));
    }
    for (const clearing of workspace.runtimeClearings || []) {
      for (let r = clearing.y - 1; r <= clearing.y + clearing.h; r++) for (let c = clearing.x - 1; c <= clearing.x + clearing.w; c++) context.claimed.add(sourceKey(c, r));
    }
    const ordered = (locales || []).filter(hasTerrainRules).slice().sort((a, b) => Number(!!a.placement?.placeLast) - Number(!!b.placement?.placeLast)
      || placementRules.biggestFirst(a, b)); // Biggest first; Banubu still claims the last valid cliff after every other generated landmark.
    for (const locale of ordered) {
      const result = placeOne(context, locale, options);
      diagnostics.push(result.diagnostic);
    }
    workspace.localeTerrainDiagnostics = diagnostics;
    return workspace;
  }

  function isolatedLocaleAvoidPoints(layout, localeId = 'locale_banubu_shrine') {
    const instance = layout?.localeInstances?.find(item => item.localeId === localeId); // Late-spawned camps must avoid the same live cave site selected by the terrain generator.
    if (!instance) return [];
    const anchor = instance.connectors?.[0] || instance.objects?.[0] || instance; // Prefer the actual walkable mouth over the stamped locale origin.
    const col = Number(anchor.x ?? anchor.col), row = Number(anchor.y ?? anchor.row);
    if (!Number.isFinite(col) || !Number.isFinite(row)) return [];
    const size = Math.min(Number(layout.cols) || 0, Number(layout.rows) || 0); // Final-grid dimensions yield a scale-appropriate separation buffer.
    return [{ col, row, minDistance: Math.max(16, size * 0.25) }];
  }

  function allowedInZone(locale, zoneMapId) {
    const allowed = locale?.placement?.allowedZones; // Empty allowed-zone list preserves the existing “any wilderness zone” convention.
    return !Array.isArray(allowed) || allowed.length === 0 || allowed.includes(zoneMapId);
  }

  function install(generator) {
    if (!generator || generator.__terrainAwareLocalesInstalled) return generator;
    generator.__terrainAwareLocalesInstalled = true;

    const originalGenerateWorkspace = typeof generator.generateWorkspace === 'function' ? generator.generateWorkspace.bind(generator) : null; // Direct lab/custom generation wrapper.
    if (originalGenerateWorkspace) {
      generator.generateWorkspace = function terrainAwareGenerateWorkspace(seedText, overrides = {}) {
        const allLocales = Array.isArray(overrides.locales) ? overrides.locales : []; // Caller-supplied locale list is split so legacy locales still run inside the original generator.
        const terrainLocales = allLocales.filter(hasTerrainRules);
        const legacyLocales = allLocales.filter(locale => !hasTerrainRules(locale));
        const cleanOverrides = terrainLocales.length ? { ...overrides, locales: legacyLocales } : overrides; // Avoids legacy stampLocale seeing a cave that intentionally overlaps terrain.
        const workspace = originalGenerateWorkspace(seedText, cleanOverrides);
        return terrainLocales.length ? placeTerrainAwareLocales(workspace, terrainLocales, { seed: seedText, sourceWidth: cleanOverrides.width }) : workspace;
      };
    }

    const originalGenerateZoneWorkspace = typeof generator.generateZoneWorkspace === 'function' ? generator.generateZoneWorkspace.bind(generator) : null; // Game/Tothal Shift zone wrapper.
    if (originalGenerateZoneWorkspace) {
      generator.generateZoneWorkspace = function terrainAwareGenerateZoneWorkspace(zoneMapId, seedText, locales = []) {
        const eligible = (Array.isArray(locales) ? locales : []).filter(locale => allowedInZone(locale, zoneMapId)); // Match the base generator's allowedZones filtering before splitting modes.
        const terrainLocales = eligible.filter(hasTerrainRules);
        const legacyLocales = eligible.filter(locale => !hasTerrainRules(locale));
        const workspace = originalGenerateZoneWorkspace(zoneMapId, seedText, legacyLocales);
        return terrainLocales.length ? placeTerrainAwareLocales(workspace, terrainLocales, { seed: seedText }) : workspace;
      };
    }
    return generator;
  }

  return {
    install,
    hasTerrainRules,
    compileLocale,
    inferGenerationScale,
    appendInteriorTransition,
    placeTerrainAwareLocales,
    isolatedLocaleAvoidPoints, // Shared camp-distance policy; tribe and bandit generators must not duplicate the cave locator.
    evaluateCandidateForTest(workspace, locale, anchorC, anchorR, options = {}) {
      const scale = Math.max(1, Number(options.scale) || inferGenerationScale(workspace, options.sourceWidth)); // Test hook uses the same compiler/context as production placement.
      const compiled = compileLocale(locale, scale);
      const context = { workspace, root: rootMap(workspace), plateauMaps: plateauMaps(workspace), plateauElev: plateauElevations(workspace), seed: String(options.seed || 'test') };
      return compiled ? evaluateCandidate(context, compiled, anchorC, anchorR) : { ok: false, reason: 'compile failed' };
    },
  };
});
