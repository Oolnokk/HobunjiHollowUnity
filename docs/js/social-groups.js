// Temporary leader-and-followers groups, formed from whoever in a clique is near.
// The caller owns the clique (who may group), leader choice and what following
// means; this only tracks who is currently together. Nothing is saved.
// Used by js/family-kid-clique.js and js/weekend-npc-cliques.js.
(() => {
  'use strict';
  // options: walker(id), available(id), leaderOf(ids), gameHour(), hash(text),
  // keepsUp(id, leaderId) — true to stay grouped however far behind.
  function create(options) {
    const joinTiles = options.joinTiles ?? 5, leaveTiles = options.leaveTiles ?? 8;
    const restHours = options.restHours ?? 0.5, seenMs = options.seenMs ?? 3000;
    const groups = new Map(); // id → { ids:Set, since, until }
    const restUntil = new Map(), seen = new Map();

    const resting = (id, now) => { const left = (restUntil.get(id) ?? now) - now; return left > 0 && left <= restHours; };
    // A member counts only while their routine keeps asking about their group.
    const present = id => Date.now() - (seen.get(id) ?? -Infinity) < seenMs && options.available?.(id) !== false;
    function within(a, b, tiles) {
      const wa = options.walker(a), wb = options.walker(b);
      const pa = wa?.root?.position, pb = wb?.root?.position;
      return !!(pa && pb) && wa.area === wb.area && Math.hypot(pa.x - pb.x, pa.z - pb.z) <= tiles;
    }
    function view(group) {
      const ids = [...group.ids];
      return { ids, leaderId: options.leaderOf(ids), since: group.since, until: group.until };
    }
    // Drop members who got busy, grew apart or ran out of time.
    function refresh(group, now) {
      if (now >= group.until || now < group.since) {
        for (const id of group.ids) { groups.delete(id); restUntil.set(id, now + restHours); }
        group.ids.clear();
        return null;
      }
      const free = [...group.ids].filter(present);
      const lead = free.length ? options.leaderOf(free) : null;
      const kept = free.filter(id => id === lead || within(id, lead, leaveTiles) || options.keepsUp?.(id, lead));
      for (const id of group.ids) if (!kept.includes(id)) groups.delete(id);
      group.ids = new Set(kept);
      if (kept.length < 2) { for (const id of kept) groups.delete(id); group.ids.clear(); return null; }
      return view(group);
    }

    // The id's current group, forming or joining one with a nearby clique mate.
    function groupOf(id, cliqueIds) {
      const now = options.gameHour();
      seen.set(id, Date.now());
      const current = groups.get(id);
      const live = current && refresh(current, now);
      if (live?.ids.includes(id)) return live;
      if (resting(id, now) || options.available?.(id) === false) return null;
      for (const other of cliqueIds) {
        if (other === id || !present(other) || resting(other, now)) continue;
        const theirs = groups.get(other);
        const found = theirs && refresh(theirs, now);
        if (theirs && !found) continue;
        if (!within(id, found ? found.leaderId : other, joinTiles)) continue;
        // A group lasts one to two game hours.
        const group = found ? theirs : { ids: new Set([other]), since: now, until: now + 1 + (options.hash(`${other}:${id}:${now}`) % 100) / 100 };
        group.ids.add(id);
        for (const member of group.ids) groups.set(member, group);
        return refresh(group, now);
      }
      return null;
    }

    return Object.freeze({
      groupOf,
      snapshot: () => [...new Set(groups.values())].map(view),
      clear: () => { groups.clear(); restUntil.clear(); seen.clear(); },
    });
  }
  window.SocialGroups = Object.freeze({ create });
})();
