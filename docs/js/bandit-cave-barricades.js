// BanditCaveBarricades — the planked walls a hideout gang holds its cave with.
//
// Inside, walls cut the cave across its narrow necks into stages: bandits behind
// a wall cannot walk out to the player, so only the front stage fights in melee
// while a few from the stage behind shoot from up on the wall. Outside, sentries
// shoot from behind barricades flanking the mouth.
//
// The barricades themselves are js/combat/battle-barricades.js (raiseFixed: no
// owner, never charged, never hacked by bandits). This module owns where they
// stand, who is posted on them and which ones the player has broken (saved on
// the cave's hideout state). It ticks from BattleBarricades.tick.
(() => {
  'use strict';
  const SENTRY_WEAPONS = ['crossbow', 'fishingspear'];
  const MAX_WALLS = 3, MAX_WALL_TILES = 18;
  const MIN_STAGE_TILES = 12, MIN_STAGE_SHARE = 0.15, MIN_STAGE_DEPTH = 4; // No stage smaller than this part of the floor.
  // By wall count, front first: bandits per stage, and shooters per wall.
  const STAGE_SPAWNS = { 1: [4, 6], 2: [3, 3, 4], 3: [3, 3, 2, 2] }, WALL_POSTS = { 1: [2], 2: [2, 2], 3: [2, 1, 1] };
  const OUTSIDE_DEPTHS = [4, 5, 3], OUTSIDE_SIDES = [[-2, -1], [1, 2]], OUTSIDE_NEAR = 30; // Tiles; the gap between the pairs is the way in.
  const key = (col, row) => col + ',' + row;
  const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  // ── Inside: cut the cave into stages ─────────────────────────────
  // `tiles`: every walkable floor tile. A whole breadth-first distance ring from
  // the entrance is always a full cut, so a wall on each of its tiles seals it.
  function partition({ tiles, entrance, blockedKeys }) {
    const floor = new Map(tiles.map(t => [key(t.col, t.row), t]));
    const start = [...floor.values()].sort((a, b) => Math.hypot(a.col - entrance.col, a.row - entrance.row) - Math.hypot(b.col - entrance.col, b.row - entrance.row))[0];
    if (!start) return null;
    const depth = new Map([[key(start.col, start.row), 0]]), queue = [start], rings = [[start]];
    for (let i = 0; i < queue.length; i++) {
      const t = queue[i], d = depth.get(key(t.col, t.row)) + 1;
      for (const [dc, dr] of STEPS) {
        const k = key(t.col + dc, t.row + dr), next = floor.get(k);
        if (!next || depth.has(k)) continue;
        depth.set(k, d); queue.push(next); (rings[d] ||= []).push(next);
      }
    }
    const before = [0];
    for (const ring of rings) before.push(before.at(-1) + ring.length);
    // Only ring tiles that lead further in need planking; a dead end on the ring is no way past.
    const gate = d => rings[d].filter(t => STEPS.some(([dc, dr]) => depth.get(key(t.col + dc, t.row + dr)) === d + 1));
    const fits = d => gate(d).length <= MAX_WALL_TILES && gate(d).every(t => !blockedKeys.has(key(t.col, t.row)));
    const total = before.at(-1), minStage = Math.max(MIN_STAGE_TILES, total * MIN_STAGE_SHARE);
    const candidates = rings.map((_, d) => d).filter(d => d >= MIN_STAGE_DEPTH && d < rings.length - 2 && fits(d));
    const sizes = picks => [...picks, rings.length].map((d, i) => (d < rings.length ? before[d] : total) - (i ? before[picks[i - 1] + 1] : 0));
    let cuts = null, bestScore = Infinity;
    // As many walls as leave every stage big enough; among those, short walls and even stages.
    const search = (count, picks, from) => {
      if (picks.length === count) {
        const stages = sizes(picks);
        if (stages.at(-1) < minStage) return;
        const score = picks.reduce((sum, d) => sum + gate(d).length * total * 0.02, 0)
          + stages.reduce((sum, n) => sum + Math.abs(n - total / (count + 1)), 0);
        if (score < bestScore) { bestScore = score; cuts = [...picks]; }
        return;
      }
      for (let i = from; i < candidates.length; i++) {
        const d = candidates[i], last = picks.at(-1);
        if (last !== undefined && d < last + MIN_STAGE_DEPTH) continue;
        if (before[d] - (last === undefined ? 0 : before[last + 1]) >= minStage) search(count, [...picks, d], i + 1);
      }
    };
    for (let count = MAX_WALLS; count && !cuts; count--) search(count, [], 0);
    if (!cuts) return null;
    const walls = cuts.flatMap((d, wall) => gate(d).map(t => {
      const [dx, dz] = STEPS.find(([dc, dr]) => depth.get(key(t.col + dc, t.row + dr)) === d - 1); // The face looks back at the entrance.
      return { col: t.col, row: t.row, dx, dz, wall };
    }));
    const stages = [...cuts, rings.length].map((d, i) => rings.slice(i ? cuts[i - 1] + 1 : 3, d).flat()); // Never on the doorstep.
    return { walls, stages };
  }

  // Spawn list in gang-slot order. A gang can be as few as five, so the order is
  // who matters most: the captain (deepest), the front line, a shooter on each
  // wall, then everyone else.
  function stageSpawns(layout, pick) {
    const count = layout.stages.length - 1;
    const melee = layout.stages.map((tiles, i) => pick(tiles, STAGE_SPAWNS[count][i]).map(t => ({ col: t.col, row: t.row })));
    const posts = [];
    for (let wall = 0; wall < count; wall++) {
      const line = layout.walls.filter(w => w.wall === wall), n = Math.min(WALL_POSTS[count][wall], line.length);
      posts.push(Array.from({ length: n }, (_, i) => line[n > 1 ? i * (line.length - 1) : line.length >> 1]).map(w => {
        const spawn = melee[wall + 1].pop(); // Each shooter comes out of the stage behind the wall.
        return spawn && { ...spawn, post: { col: w.col, row: w.row } };
      }).filter(Boolean));
    }
    const captain = melee.at(-1).shift(), front = melee[0];
    return [captain, ...front.slice(0, 2), ...posts.map(p => p[0]), ...front.slice(2), ...posts.flatMap(p => p.slice(1)), ...melee.slice(1).flat()].filter(Boolean);
  }

  // ── Runtime ──────────────────────────────────────────────────────
  let raised = new Map(); // wall id -> barricade, current area only.
  let currentArea = null, timer = 0, posted = [], sentries = new Map(), spawning = false, lastError = null;

  function breakWall(state, id) {
    if (!(state.brokenBarricades ||= []).includes(id)) state.brokenBarricades.push(id);
    window.CaveSiteSystem?.saveHideoutState?.();
  }

  function raise(area, id, state, wall) {
    const B = window.BattleBarricades;
    const old = raised.get(id);
    if (old && B.standing(old)) return old;
    if (state.brokenBarricades?.includes(id)) return null;
    const b = B.raiseFixed({ area, ...wall, onDestroyed: () => breakWall(state, id) });
    if (b) raised.set(id, b); else raised.delete(id);
    return b;
  }

  // Puts a shooter up on a wall, or lets it down once the wall is gone.
  function hold(c, b, deps) {
    if (!(c.health > 0)) return;
    if (b && window.BattleBarricades.standing(b)) {
      if (!c.rampartPost) {
        c.rampartPost = { ...window.BattleBarricades.postAt(b), barricade: b };
        c.surfaceYOverride = () => (c.health > 0 ? c.rampartPost?.surfaceY : undefined);
      }
      c.rampartPost.barricade = b;
      c.x = c.rampartPost.x; c.y = c.rampartPost.y;
    } else if (c.rampartPost) {
      delete c.rampartPost;
      delete c.surfaceYOverride;
    }
  }

  function inside(area, deps) {
    const cave = window.CaveSiteSystem?.hideoutBarricades?.(area);
    if (!cave) return false;
    for (const wall of cave.walls) raise(area, 'in:' + key(wall.col, wall.row), cave.state, wall);
    for (const c of deps.getHostiles?.() || []) {
      if (c.caveSiteMapId !== area || !c.cavePost) continue;
      hold(c, raised.get('in:' + key(c.cavePost.col, c.cavePost.row)), deps);
    }
    return true;
  }

  async function postSentry(area, site, index, b, deps) {
    spawning = true;
    try {
      const cfg = await window.BanditCombat.loadGangConfig();
      if (!cfg || deps.getCurrentArea() !== area) return;
      const rec = window.BanditCamps.registerHideout(site.profile, site.state, site.site, cfg);
      if (!rec || !window.BattleBarricades.standing(b)) return;
      const post = window.BattleBarricades.postAt(b), id = site.profile.signature + ':' + index;
      const entity = await window.BanditCamps.spawnHideoutMember(rec, index, post.x, post.y, { areaId: area, rank: 'grunt',
        defOverride: { rangedWeaponKey: SENTRY_WEAPONS[index % SENTRY_WEAPONS.length] },
        extra: { hideoutSlot: null, caveSiteMapId: null, caveSentry: id, ruinWaveAwareness: true } });
      if (!entity) return;
      if (deps.getCurrentArea() !== area) { deps.despawnCreature?.(entity); return; }
      deps.getHostiles().add(entity);
      rec.gangIds.add(entity.id);
      sentries.set(id, entity);
    } catch (error) {
      lastError = error.message;
      window.__farmLog?.('[cave-barricades] sentry failed: ' + error.message, 'warn');
    } finally { spawning = false; }
  }

  // Two short walls either side of the way in, facing out from the mouth.
  function outsidePlan(site, deps) {
    const mx = Math.floor(site.site.x), my = Math.floor(site.site.y);
    for (const [dx, dz] of [[0, 1], [1, 0], [-1, 0], [0, -1]]) { // Mouths open south; fall back where one does not.
      for (const depth of OUTSIDE_DEPTHS) {
        const pairs = OUTSIDE_SIDES.map(pair => pair.map(side => ({ col: mx + dx * depth + dz * side, row: my + dz * depth - dx * side, dx, dz }))
          .filter(t => deps.canPlaceBarricade?.(t.col, t.row, deps.getGroundY?.((mx + 0.5) * deps.TILE, (my + 0.5) * deps.TILE)) === true));
        if (pairs.some(p => p.length)) return pairs.filter(p => p.length);
      }
    }
    return null;
  }

  const outsidePlans = new Map(); // signature -> pairs, so broken walls keep their ids.
  function outside(area, deps) {
    const player = deps.getPlayer?.();
    if (!player) return;
    for (const site of window.CaveSiteSystem?.hideoutSitesForZone?.(area) || []) {
      if (site.state.occupantsCleared) continue;
      if (Math.hypot(player.x / deps.TILE - site.site.x, player.y / deps.TILE - site.site.y) > OUTSIDE_NEAR) continue;
      let pairs = outsidePlans.get(site.profile.signature);
      if (!pairs) {
        pairs = outsidePlan(site, deps);
        if (!pairs) continue; // Someone may be standing there; look again next time.
        outsidePlans.set(site.profile.signature, pairs);
      }
      pairs.forEach((pair, index) => {
        const walls = pair.map(w => raise(area, 'out:' + key(w.col, w.row), site.state, w)).filter(Boolean);
        const id = site.profile.signature + ':' + index;
        let c = sentries.get(id) || [...deps.getHostiles()].find(h => h.caveSentry === id);
        if (c) {
          sentries.set(id, c);
          if (!(c.health > 0)) { // Stays dead for this hideout.
            if (!(site.state.deadSentries ||= []).includes(index)) { site.state.deadSentries.push(index); window.CaveSiteSystem.saveHideoutState?.(); }
          } else hold(c, walls.at(-1), deps);
        } else if (walls.length && !spawning && !site.state.deadSentries?.includes(index)) postSentry(area, site, index, walls.at(-1), deps);
      });
    }
  }

  function tick(dt, area, deps) {
    if (area !== currentArea) { currentArea = area; raised = new Map(); sentries = new Map(); timer = 0; }
    posted = [];
    for (const c of deps.getHostiles?.() || []) if (c.rampartPost?.barricade) { hold(c, c.rampartPost.barricade, deps); posted.push(c); }
    timer -= dt;
    if (timer > 0 || !window.BattleBarricades) return;
    timer = 0.4;
    if (!inside(area, deps) && !String(area).startsWith('map_i_')) outside(area, deps);
  }

  window.BanditCaveBarricades = { partition, stageSpawns, tick,
    debugSnapshot: () => ({ area: currentArea, walls: [...raised.keys()], sentries: [...sentries.keys()],
      posted: posted.map(c => ({ state: c.state, health: c.health, weapon: c.def?.rangedWeaponKey, action: c._rangedAction?.kind || null, loaded: !!c._rangedLoaded, surfaceY: c.rampartPost?.surfaceY })), lastError }) };
})();
