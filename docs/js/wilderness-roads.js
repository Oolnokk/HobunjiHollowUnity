// Guaranteed wilderness road network.
//
// The generator's painted paths are only paint: the plateau fold turns every
// cliff they cross into an impassable `incline` wall, so a road could stop
// dead at a mesa. This pass runs on the folded zone grid (the one the game
// builds from, see TerrainPreview.buildMergedZoneGrid) and cuts real roads:
// level stretches are `path` tiles, climbs are `ramp` tiles graded at most
// MAX_GRADE tiers per tile, hills in the way become canyons with rock walls,
// and water is crossed on a causeway.
//
// Anchors per zone (marked on the tiles as `roadAnchor`):
//   hollow     the gate back to Hobunji Hollow (every zone)
//   tradeExit  the southern road into the Cloud Forest (Slagothim caravans)
//   chiefCamp  the reserved chief-camp clearing (every zone)
//   northGate  the far northern edge of the Northern Cliffs (reserved for later)
// Every route grows out of the road already built, so the network is one tree.
// Patrols of any kind can follow it with WildernessRoads.route(layout, a, b).
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WildernessRoads = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MAX_GRADE = 0.2;      // Elevation tiers per tile: 0.5 world units, under the game's 0.55 step limit.
  const HALF_WIDTH = 1;       // Roads are three tiles wide, so diagonal stretches stay cardinally connected.
  const EDGE_MARGIN = 4;      // Routes keep this far from the map border except at their gates.
  const NORTH_GATE_ZONES = ['map_northern_cliffs'];
  const WATER = new Set(['river', 'stream', 'waterfall']);
  // Delivery buildings that stand beside a road (js/burden-deliveries.js). `w`/`d` are the piece's own footprint,
  // door side = +d. Each gets level ground with a one-tile apron, and marks the road tile in front as `anchor`.
  const DEPOTS = {
    map_northern_cliffs: { near: 'northGate', anchor: 'ikmcDepotA', id: 'bldg_ikmc_depot_a', label: 'IKMC Harugasirri Depot A', pieceFile: 'config/pieces/ikmc-outpost.json', w: 11, d: 7 },
    map_southern_cloud_forest: { near: 'tradeExit', anchor: 'slagothimPost', id: 'bldg_slagothim_post', label: 'Slagothim Trading Post', pieceFile: 'config/pieces/slagothim-trading-post.json', w: 10, d: 5 },
  };
  const SQRT2 = Math.SQRT2;
  const STEPS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2]];

  const tileHeight = t => (t.type === 'ramp' ? t.rampElevation || 0 : t.elevTier || 0);
  const round = (v, step = 1000) => Math.round(v * step) / step;

  // ── Grid ─────────────────────────────────────────────────────────────
  function buildField(merged, workspace) {
    const cols = merged.cols, rows = merged.rows, n = cols * rows;
    const tiles = new Array(n), natural = new Float32Array(n), penalty = new Float32Array(n);
    const reserved = new Set(workspace.roadReserve || []);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = r * cols + c, t = merged.tiles.get(c + ',' + r);
      tiles[i] = t || null;
      if (!t) { penalty[i] = Infinity; continue; }
      natural[i] = tileHeight(t);
      if (WATER.has(t.type)) penalty[i] += 9;
      if (t.type === 'path' || t.type === 'ramp') penalty[i] -= 0.35; // Follow roads the generator already painted.
      if (reserved.has(c + ',' + r)) penalty[i] -= 0.45; // Follow the corridor kept clear for the road.
      if (t.mapBoundary) penalty[i] += 12;
      if (c < EDGE_MARGIN || r < EDGE_MARGIN || c >= cols - EDGE_MARGIN || r >= rows - EDGE_MARGIN) penalty[i] += 8;
    }
    // Footprints a road must not run through.
    const blocked = new Uint8Array(n);
    const block = (x, y, w = 1, h = 1, pad = HALF_WIDTH + 1) => {
      for (let r = Math.floor(y) - pad; r < Math.floor(y) + Math.ceil(h) + pad; r++)
        for (let c = Math.floor(x) - pad; c < Math.floor(x) + Math.ceil(w) + pad; c++)
          if (c >= 0 && r >= 0 && c < cols && r < rows) blocked[r * cols + c] = 1;
    };
    for (const d of workspace.animalDens || []) block(d.x, d.y, d.w, d.h);
    for (const t of workspace.rootTotems || []) block(t.x, t.y);
    for (const inst of workspace.localeInstances || []) for (const o of inst.objects || []) block(o.x, o.y, o.w || 1, o.h || 1);
    for (const c of workspace.runtimeClearings || []) if (c.use !== 'big') block(c.x, c.y, c.w, c.h, HALF_WIDTH);
    for (const b of merged.buildings || []) block(b.gridX, b.gridZ, b.footprintW || b.w || 1, b.footprintD || b.h || 1);
    const keep = new Uint8Array(n); // Camp clearings, which road walls and cliff edges leave alone.
    for (const k of workspace.runtimeClearings || [])
      for (let r = k.y - 1; r <= k.y + k.h; r++) for (let c = k.x - 1; c <= k.x + k.w; c++) if (c >= 0 && r >= 0 && c < cols && r < rows) keep[r * cols + c] = 1;
    return { cols, rows, tiles, natural, penalty, blocked, keep, road: new Float32Array(n).fill(NaN), pad: new Uint8Array(n) };
  }

  // ── Search ───────────────────────────────────────────────────────────
  // A* from every tile of the road built so far (or one start tile) to any
  // goal tile. Climbing costs far more than distance, so routes go up gullies
  // and round hills, and only cut through when going round is longer still.
  function search(field, sources, goals) {
    const { cols, rows, natural, penalty, blocked, pad } = field, n = cols * rows;
    const g = new Float64Array(n).fill(Infinity), came = new Int32Array(n).fill(-1), done = new Uint8Array(n);
    const heapNode = [], heapPri = [];
    const push = (node, pri) => {
      let i = heapNode.length;
      while (i > 0) { const p = (i - 1) >> 1; if (heapPri[p] <= pri) break; heapNode[i] = heapNode[p]; heapPri[i] = heapPri[p]; i = p; }
      heapNode[i] = node; heapPri[i] = pri;
    };
    const pop = () => {
      const top = heapNode[0], node = heapNode.pop(), pri = heapPri.pop(), size = heapNode.length;
      if (size) {
        let i = 0;
        for (;;) {
          let k = i * 2 + 1;
          if (k >= size) break;
          if (k + 1 < size && heapPri[k + 1] < heapPri[k]) k++;
          if (heapPri[k] >= pri) break;
          heapNode[i] = heapNode[k]; heapPri[i] = heapPri[k]; i = k;
        }
        heapNode[i] = node; heapPri[i] = pri;
      }
      return top;
    };
    const goalList = [...goals], gx = goalList.map(i => i % cols), gy = goalList.map(i => (i / cols) | 0);
    const box = [Math.min(...gx), Math.max(...gx), Math.min(...gy), Math.max(...gy)];
    const heuristic = (c, r) => 0.6 * Math.hypot(Math.max(box[0] - c, 0, c - box[1]), Math.max(box[2] - r, 0, r - box[3]));
    for (const s of sources) { g[s] = 0; push(s, heuristic(s % cols, (s / cols) | 0)); }
    while (heapNode.length) {
      const i = pop();
      if (done[i]) continue;
      done[i] = 1;
      if (goals.has(i)) {
        const path = [];
        for (let k = i; k !== -1; k = came[k]) path.push(k);
        return path.reverse();
      }
      const c = i % cols, r = (i / cols) | 0;
      for (const [dc, dr, len] of STEPS) {
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const j = nr * cols + nc;
        if (done[j] || penalty[j] === Infinity) continue;
        if ((blocked[j] || pad[j]) && !goals.has(j)) continue;
        const rise = Math.abs(natural[j] - natural[i]);
        const cost = g[i] + len * Math.max(0.3, 1 + penalty[j]) + rise * 14 + Math.max(0, rise - MAX_GRADE * len) * 6;
        if (cost < g[j]) { g[j] = cost; came[j] = i; push(j, cost + heuristic(nc, nr)); }
      }
    }
    return null;
  }

  // ── Early reservation ────────────────────────────────────────────────
  // The generator calls this on its own (half-scale) grid before anything is
  // placed, so dens, locales and camps keep off the line a road will take.
  // Returns the [c, r] centerline from any source to any goal, or null.
  function planCorridor({ cols, rows, height, penalty, sources, goals }) {
    const n = cols * rows;
    const field = { cols, rows, natural: new Float32Array(n), penalty: new Float32Array(n), blocked: new Uint8Array(n), pad: new Uint8Array(n) };
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      field.natural[i] = height(c, r);
      field.penalty[i] = penalty(c, r) + (c < 3 || r < 3 || c >= cols - 3 || r >= rows - 3 ? 8 : 0);
    }
    const path = search(field, sources.map(([c, r]) => r * cols + c), new Set(goals.map(([c, r]) => r * cols + c)));
    return path && path.map(i => [i % cols, (i / cols) | 0]);
  }

  // ── Grading ──────────────────────────────────────────────────────────
  // Height along the route: never steeper than MAX_GRADE, mostly cutting
  // (canyons) with a little fill, and pinned to the fixed heights at its ends.
  function grade(field, path, startHeight, endHeight) {
    const { cols, tiles, natural } = field, n = path.length;
    const s = new Float64Array(n);
    for (let k = 1; k < n; k++) {
      const a = path[k - 1], b = path[k];
      s[k] = s[k - 1] + ((a % cols !== b % cols) && ((a / cols) | 0) !== ((b / cols) | 0) ? SQRT2 : 1);
    }
    // River beds are not ground to follow: bridge them from bank to bank.
    const want = path.map(i => (WATER.has(tiles[i].type) ? NaN : natural[i]));
    want[0] = startHeight; want[n - 1] = endHeight;
    for (let k = 1; k < n - 1; k++) {
      if (!Number.isNaN(want[k])) continue;
      let e = k; while (Number.isNaN(want[e])) e++;
      for (let q = k; q < e; q++) want[q] = want[k - 1] + (want[e] - want[k - 1]) * (s[q] - s[k - 1]) / (s[e] - s[k - 1]);
      k = e;
    }
    const length = s[n - 1] || 1;
    const slope = Math.max(MAX_GRADE, Math.abs(endHeight - startHeight) / length); // A route too short for the climb gets steeper, never broken.
    const low = want.slice(), high = want.slice();
    for (let k = 1; k < n; k++) { const d = slope * (s[k] - s[k - 1]); low[k] = Math.min(low[k], low[k - 1] + d); high[k] = Math.max(high[k], high[k - 1] - d); }
    for (let k = n - 2; k >= 0; k--) { const d = slope * (s[k + 1] - s[k]); low[k] = Math.min(low[k], low[k + 1] + d); high[k] = Math.max(high[k], high[k + 1] - d); }
    return low.map((v, k) => {
      const blend = v * 0.75 + high[k] * 0.25;
      const floor = Math.max(startHeight - slope * s[k], endHeight - slope * (length - s[k]));
      const ceil = Math.min(startHeight + slope * s[k], endHeight + slope * (length - s[k]));
      return round(Math.min(ceil, Math.max(floor, blend)));
    });
  }

  // Widens the graded centerline; each new road tile takes the height of the
  // nearest centerline tile. Existing road keeps its height.
  function lay(field, path, heights) {
    const { cols, rows, road, pad } = field, near = new Map();
    path.forEach((i, k) => {
      const c = i % cols, r = (i / cols) | 0;
      for (let dr = -HALF_WIDTH; dr <= HALF_WIDTH; dr++) for (let dc = -HALF_WIDTH; dc <= HALF_WIDTH; dc++) {
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const j = nr * cols + nc, d = dc * dc + dr * dr, best = near.get(j);
        if (pad[j] || !field.tiles[j]) continue;
        if (!best || d < best.d) near.set(j, { d, h: heights[k] });
      }
    });
    for (const [j, { h }] of near) if (Number.isNaN(road[j])) road[j] = h;
  }

  // Where roads run side by side or join, their tiles can carry different
  // heights: a ledge across the road. Level those out. Fixed tiles (where the
  // road meets ground that is not changing) stay put.
  function smooth(field, fixed) {
    const { cols, road } = field, limit = MAX_GRADE;
    for (let pass = 0; pass < 40; pass++) {
      let moved = false;
      for (let i = 0; i < road.length; i++) {
        if (Number.isNaN(road[i])) continue;
        for (const j of [i % cols < cols - 1 ? i + 1 : -1, i + cols]) {
          if (j < 0 || j >= road.length || Number.isNaN(road[j])) continue;
          const gap = road[i] - road[j], excess = Math.abs(gap) - limit;
          if (excess <= 0.005 || (fixed.has(i) && fixed.has(j))) continue;
          const shift = Math.sign(gap) * excess / (fixed.has(i) || fixed.has(j) ? 1 : 2);
          if (!fixed.has(i)) road[i] = round(road[i] - shift);
          if (!fixed.has(j)) road[j] = round(road[j] + shift);
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  // ── Writing the grid ─────────────────────────────────────────────────
  function carve(field, merged, workspace) {
    const { cols, rows, tiles, road } = field;
    const roadKeys = new Set(), boulders = new Set();
    const around = (i, visit) => {
      const c = i % cols, r = (i / cols) | 0;
      for (const [dc, dr] of STEPS) {
        const nc = c + dc, nr = r + dr;
        if (nc >= 0 && nr >= 0 && nc < cols && nr < rows) visit(nr * cols + nc);
      }
    };
    for (let i = 0; i < road.length; i++) {
      if (Number.isNaN(road[i])) continue;
      const t = tiles[i], h = road[i];
      // Flat path tiles only where nothing beside them is lower or sloping;
      // everything else is ramp, which the game lets actors step along and
      // gives side curtains.
      let level = Math.abs(h - Math.round(h)) < 0.001;
      around(i, j => {
        if (!tiles[j]) return;
        const other = Number.isNaN(road[j]) ? field.natural[j] : road[j];
        if (Number.isNaN(road[j]) ? other < h - 0.15 : Math.abs(other - h) > 0.15) level = false;
      });
      if (t.boulderId) boulders.add(t.boulderId);
      t.type = level ? 'path' : 'ramp';
      t.elevTier = level ? Math.round(h) : Math.floor(h + 0.001);
      t.rampElevation = level ? 0 : h;
      t.incline = false;
      t.skipFloor = false;
      t.road = true;
      delete t.mesaGroundOwned; delete t.mapBoundary; delete t.floraKind; delete t.rockKind; delete t.boulderId;
      roadKeys.add(t.c + ',' + t.r);
    }
    // Cliff walls above the road (canyon sides). They stay in their mesa, so
    // the mesa draws the rock face down to the road floor.
    for (let i = 0; i < road.length; i++) {
      if (Number.isNaN(road[i])) continue;
      around(i, j => {
        const t = tiles[j];
        if (!t || !Number.isNaN(road[j]) || field.keep[j]) return;
        const height = tileHeight(t);
        if (height <= road[i] + 0.15) return;
        t.incline = true; t.skipFloor = true;
        t.elevTier = Math.min(t.elevTier || 0, Math.floor(road[i] + 0.001));
        if (t.type === 'ramp') { t.type = 'grass'; t.rampElevation = 0; }
      });
    }
    // Where the ground falls away beside the road, an outline of solid tiles
    // carries a tapered cliff face down to it, as around a plateau.
    const edges = new Set();
    for (let i = 0; i < road.length; i++) {
      if (Number.isNaN(road[i])) continue;
      around(i, j => {
        const t = tiles[j];
        if (!t || !Number.isNaN(road[j]) || field.keep[j] || t.mapBoundary || WATER.has(t.type)) return; // Camp clearings stay as generated.
        if (field.natural[j] >= road[i] - 0.2) return;
        if (t.boulderId) boulders.add(t.boulderId);
        t.incline = true; t.skipFloor = true; t.rampCurtain = true;
        t.type = 'grass'; t.rampElevation = 0;
        t.elevTier = Math.floor(field.natural[j] + 0.001);
        delete t.floraKind; delete t.rockKind; delete t.boulderId;
        edges.add(t.c + ',' + t.r);
      });
    }
    // A boulder clipped by the road goes entirely.
    for (const t of merged.tiles.values()) {
      if (t.boulderId && boulders.has(t.boulderId)) { t.type = 'grass'; delete t.rockKind; delete t.boulderId; }
    }
    for (const mesa of merged.mesas || []) {
      if (mesa.maskWorldKeys) for (const key of [...roadKeys, ...edges]) mesa.maskWorldKeys.delete(key);
    }
    if (workspace.wildernessFoliageFurniture) {
      workspace.wildernessFoliageFurniture = workspace.wildernessFoliageFurniture.filter(item => {
        for (let r = item.row; r < item.row + (item.footprintD || 1); r++)
          for (let c = item.col; c < item.col + (item.footprintW || 1); c++) if (roadKeys.has(c + ',' + r) || edges.has(c + ',' + r)) return false;
        return true;
      });
    }
    return roadKeys;
  }

  // A plateau rim left between the road and the level clearing would still be
  // a wall, so the clearing tiles the road touches are made plain ground.
  function openClearingSide(field, merged, clearing) {
    const { cols, road, natural } = field;
    const height = natural[(clearing.y + (clearing.h >> 1)) * cols + clearing.x + (clearing.w >> 1)];
    for (let r = clearing.y; r < clearing.y + clearing.h; r++) for (let c = clearing.x; c < clearing.x + clearing.w; c++) {
      const t = field.tiles[r * cols + c];
      if (!t?.incline) continue;
      if (![-1, 1, -cols, cols].some(step => Math.abs(road[r * cols + c + step] - height) <= 0.15)) continue;
      t.incline = false; t.skipFloor = false; t.elevTier = Math.round(height);
      for (const mesa of merged.mesas || []) mesa.maskWorldKeys?.delete(c + ',' + r);
    }
  }

  // ── Depots ───────────────────────────────────────────────────────────
  // The best level spot beside a road, searched back from its far end: near the end, little earth to move, and a
  // straight, flat stretch of road in front. Returns { x, y, w, d, height, front, tiles, rotationDeg } or null.
  function findDepotSite(field, path, depot) {
    const { cols, rows, road, natural, blocked, pad, tiles } = field;
    const along = depot.w + 2, deep = depot.d + 2, half = along >> 1; // One spare tile all round.
    const at = k => ({ c: path[k] % cols, r: (path[k] / cols) | 0 });
    let best = null;
    for (let back = half; back < Math.min(path.length - half, 90); back++) {
      const k = path.length - 1 - back, mid = at(k);
      const height = Math.round(road[path[k]]);
      for (const vertical of [true, false]) {
        let lo = Infinity, hi = -Infinity, bend = 0, low = Infinity, high = -Infinity;
        for (let j = k - half; j <= k + half; j++) {
          const p = at(j), side = vertical ? p.c : p.r, run = vertical ? p.r : p.c;
          lo = Math.min(lo, side); hi = Math.max(hi, side); low = Math.min(low, run); high = Math.max(high, run);
          bend += Math.abs(road[path[j]] - height);
        }
        if (hi - lo > 2 || high - low < along - 2) continue; // Not a straight stretch in this direction.
        for (const sign of [1, -1]) {
          const front = sign > 0 ? hi + HALF_WIDTH + 1 : lo - HALF_WIDTH - 1; // First row of tiles clear of the road.
          const near = sign > 0 ? front : front - deep + 1, start = (vertical ? mid.r : mid.c) - half;
          const site = vertical ? { x: near, y: start, w: deep, d: along } : { x: start, y: near, w: along, d: deep };
          if (site.x < 2 || site.y < 2 || site.x + site.w > cols - 2 || site.y + site.d > rows - 2) continue;
          let cost = back * 5 + bend * 8 + (hi - lo) * 6, open = true;
          for (let r = site.y; r < site.y + site.d && open; r++) for (let c = site.x; c < site.x + site.w; c++) {
            const i = r * cols + c;
            if (!tiles[i] || blocked[i] || pad[i] || !Number.isNaN(road[i])) { open = false; break; }
            cost += Math.abs(natural[i] - height) * 0.9 + (WATER.has(tiles[i].type) ? 3 : 0) + (tiles[i].mapBoundary ? 1.5 : 0);
          }
          if (!open || (best && cost >= best.cost)) continue;
          best = { ...site, cost, height, front: { col: mid.c, row: mid.r }, stretch: [k - half, k + half],
            fill: vertical ? { x0: Math.min(lo, near), x1: Math.max(hi, near + deep - 1), y0: site.y, y1: site.y + site.d - 1 }
              : { x0: site.x, x1: site.x + site.w - 1, y0: Math.min(lo, near), y1: Math.max(hi, near + deep - 1) },
            rotationDeg: vertical ? (sign > 0 ? 270 : 90) : (sign > 0 ? 180 : 0) }; // Door turned to the road.
        }
      }
    }
    return best;
  }

  // Levels the site and the road in front of it. The ground is carried as road until carve() has cut its walls.
  function layDepot(field, path, depot, fixed) {
    const site = findDepotSite(field, path, depot);
    if (!site) return null;
    const { cols, road } = field, ground = [];
    for (let j = site.stretch[0]; j <= site.stretch[1]; j++) {
      const c = path[j] % cols, r = (path[j] / cols) | 0;
      for (let dr = -HALF_WIDTH; dr <= HALF_WIDTH; dr++) for (let dc = -HALF_WIDTH; dc <= HALF_WIDTH; dc++) {
        const i = (r + dr) * cols + c + dc;
        if (!Number.isNaN(road[i])) { road[i] = site.height; fixed.add(i); }
      }
    }
    const { x0, x1, y0, y1 } = site.fill;
    for (let r = y0; r <= y1; r++) for (let c = x0; c <= x1; c++) {
      const i = r * cols + c;
      if (!Number.isNaN(road[i]) || !field.tiles[i]) continue;
      road[i] = site.height; fixed.add(i); ground.push(i);
    }
    return { ...site, ground };
  }

  // Depot ground is plain level earth, not road, and carries the building.
  function finishDepot(field, merged, depot, site) {
    for (const i of site.ground) {
      const t = field.tiles[i];
      t.road = false; t.depotGround = depot.id;
      if (t.type === 'path') t.type = 'grass';
      merged.visualHeights?.delete?.(t.c + ',' + t.r); // No rolling ground under the foundations.
    }
    const turned = site.rotationDeg % 180 !== 0;
    (merged.buildings ||= []).push({
      id: depot.id, label: depot.label, pieceFile: depot.pieceFile, gridX: site.x + 1, gridZ: site.y + 1,
      footprintW: turned ? depot.d : depot.w, footprintD: turned ? depot.w : depot.d,
      rotationDeg: site.rotationDeg, elevTier: site.height, noEntrance: true,
    });
  }

  // ── Anchors ──────────────────────────────────────────────────────────
  function gateTile(field, gate) {
    if (!gate) return null;
    const i = gate.row * field.cols + gate.col;
    return field.tiles[i] ? i : null;
  }

  function applyMergedTiles(merged, workspace) {
    const zoneId = workspace?.zoneMapId;
    if (!zoneId || !merged?.tiles?.size) return { applied: false, reason: 'not-a-zone' };
    if (merged.roads) return { applied: false, reason: 'already-applied', ...merged.roads };
    const field = buildField(merged, workspace);
    const { cols, rows, road, natural } = field;
    const anchors = {}, warnings = [], paths = {};

    const clearing = (workspace.runtimeClearings || []).find(c => c.use === 'big');
    if (clearing) for (let r = clearing.y; r < clearing.y + clearing.h; r++) for (let c = clearing.x; c < clearing.x + clearing.w; c++) field.pad[r * cols + c] = 1;

    const hollow = gateTile(field, workspace.entry);
    if (hollow == null) return { applied: false, reason: 'no-entry' };
    anchors.hollow = hollow;
    lay(field, [hollow], [natural[hollow]]);

    const roadSources = () => {
      const out = [];
      for (let i = 0; i < road.length; i++) if (!Number.isNaN(road[i])) out.push(i);
      return out;
    };
    const connect = (name, goals, endHeight) => {
      const path = goals.size ? search(field, roadSources(), goals) : null;
      if (!path) { warnings.push(`no route to ${name}`); return; }
      const end = path[path.length - 1];
      const heights = grade(field, path, road[path[0]], endHeight ?? natural[end]);
      lay(field, path, heights);
      anchors[name] = end;
      paths[name] = path;
    };

    if (workspace.tradeExit) {
      const exit = gateTile(field, workspace.tradeExit);
      if (exit != null) connect('tradeExit', new Set([exit]));
    }
    if (NORTH_GATE_ZONES.includes(zoneId)) {
      // Arrive a little inside the border, then run straight out to the edge.
      const inset = DEPOTS[zoneId]?.near === 'northGate' ? DEPOTS[zoneId].w + 8 : EDGE_MARGIN + 2, goals = new Set(); // The run stays straight and level long enough for the depot beside it.
      for (let c = Math.floor(cols * 0.3); c < cols * 0.7; c++) if (!field.blocked[inset * cols + c]) goals.add(inset * cols + c);
      connect('northGate', goals);
      const arrived = anchors.northGate;
      if (arrived != null) {
        const run = [];
        for (let r = (arrived / cols) | 0; r >= 0; r--) run.push(r * cols + arrived % cols);
        lay(field, run, run.map(() => road[arrived]));
        paths.northGate = [...paths.northGate, ...run.slice(1)];
        anchors.northGate = run[run.length - 1];
        workspace.northGate = { col: arrived % cols, row: 0, side: 'north' };
      }
    }
    if (clearing) {
      // The road stops at the edge of the chief's ground, level with it. It
      // arrives square on a side (never a corner) and stays off the ground
      // itself, which the camp needs free of paths to be stamped.
      const goals = new Set(), inset = HALF_WIDTH + 2;
      const goal = (c, r) => { if (r >= 0 && r < rows && c >= 0 && c < cols && !field.blocked[r * cols + c]) goals.add(r * cols + c); };
      for (let c = clearing.x + inset; c < clearing.x + clearing.w - inset; c++) { goal(c, clearing.y - 2); goal(c, clearing.y + clearing.h + 1); }
      for (let r = clearing.y + inset; r < clearing.y + clearing.h - inset; r++) { goal(clearing.x - 2, r); goal(clearing.x + clearing.w + 1, r); }
      const centre = (clearing.y + (clearing.h >> 1)) * cols + clearing.x + (clearing.w >> 1);
      connect('chiefCamp', goals, natural[centre]);
    } else warnings.push('no chief camp clearing reserved');

    const fixed = new Set();
    for (const i of Object.values(anchors)) for (const step of [0, -1, 1, -cols, cols]) if (!Number.isNaN(road[i + step])) fixed.add(i + step);
    const depot = DEPOTS[zoneId], site = depot && paths[depot.near] ? layDepot(field, paths[depot.near], depot, fixed) : null;
    if (site) anchors[depot.anchor] = site.front.row * cols + site.front.col;
    else if (depot) warnings.push(`no room for ${depot.label}`);
    smooth(field, fixed);
    const roadKeys = carve(field, merged, workspace);
    if (site) finishDepot(field, merged, depot, site);
    if (clearing) openClearingSide(field, merged, clearing);
    const named = {};
    for (const [name, i] of Object.entries(anchors)) {
      const t = field.tiles[i];
      t.roadAnchor = name;
      named[name] = { col: t.c, row: t.r };
    }
    merged.roads = { version: 1, zoneId, anchors: named, tiles: roadKeys.size, warnings };
    for (const warning of warnings) console.warn(`[wilderness-roads] ${zoneId}: ${warning}`);
    return { applied: true, ...merged.roads };
  }

  // ── Following the roads ──────────────────────────────────────────────
  const anchorCache = new WeakMap();
  function indexLayout(layout) {
    let index = anchorCache.get(layout);
    if (index) return index;
    index = { road: new Set(), anchors: {} };
    const tiles = layout?.tiles?.values ? layout.tiles.values() : layout?.tiles || [];
    for (const t of tiles) {
      if (!t.road) continue;
      index.road.add(t.c + ',' + t.r);
      if (t.roadAnchor) index.anchors[t.roadAnchor] = { col: t.c, row: t.r };
    }
    anchorCache.set(layout, index);
    return index;
  }

  const anchors = layout => ({ ...indexLayout(layout).anchors });

  // Tile-by-tile road route between two anchor names (or {col,row} road
  // tiles) of a zone layout, or null. Prefers the road's middle.
  function route(layout, from, to) {
    const index = indexLayout(layout);
    const a = typeof from === 'string' ? index.anchors[from] : from;
    const b = typeof to === 'string' ? index.anchors[to] : to;
    if (!a || !b) return null;
    const has = (c, r) => index.road.has(c + ',' + r);
    const edgeCost = (c, r) => (has(c + 1, r) && has(c - 1, r) && has(c, r + 1) && has(c, r - 1) ? 0 : 1.5);
    const start = a.col + ',' + a.row, goal = b.col + ',' + b.row;
    if (!index.road.has(start) || !index.road.has(goal)) return null;
    const best = new Map([[start, 0]]), came = new Map(), buckets = [[start]];
    for (let cost = 0; cost < buckets.length; cost++) {
      for (const key of buckets[cost] || []) {
        if (key === goal) {
          const out = [];
          for (let k = goal; k; k = came.get(k)) { const [col, row] = k.split(',').map(Number); out.push({ col, row }); }
          return out.reverse();
        }
        if (Math.floor(best.get(key)) !== cost) continue;
        const [c, r] = key.split(',').map(Number);
        for (const [dc, dr, len] of STEPS) {
          const nc = c + dc, nr = r + dr, next = nc + ',' + nr;
          if (!has(nc, nr) || (dc && dr && !(has(nc, r) && has(c, nr)))) continue;
          const total = best.get(key) + len * (1 + edgeCost(nc, nr));
          if (best.has(next) && best.get(next) <= total) continue;
          best.set(next, total); came.set(next, key);
          (buckets[Math.floor(total)] ||= []).push(next);
        }
      }
    }
    return null;
  }

  return { MAX_GRADE, NORTH_GATE_ZONES, DEPOTS, planCorridor, applyMergedTiles, anchors, route };
});
