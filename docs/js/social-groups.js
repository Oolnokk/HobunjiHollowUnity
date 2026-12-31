// One registry of groups (members, one leader, succession, change notices) for
// every kind of band: proximity cliques and fixed rosters such as den packs,
// tribe hunting parties and bandit gangs. Owners decide who belongs, who should
// lead and what following means, and save their own rosters; nothing is saved here.
(() => {
  'use strict';
  const groups = new Map(), memberIndex = new Map(), listeners = new Set();
  const memberKey = (kind, id) => `${kind}\u0000${id}`; // Ids are only unique within a kind.
  const copy = group => group && { id: group.id, kind: group.kind, members: [...group.members], leaderId: group.leaderId };
  function emit(type, group, previousLeaderId) {
    for (const listener of listeners) {
      try { listener({ type, group: copy(group), previousLeaderId }); }
      catch (error) { console.warn('[SocialGroups] listener failed', error); }
    }
  }
  function disband(id) {
    const group = groups.get(id);
    if (!group) return false;
    groups.delete(id);
    for (const member of group.members) if (memberIndex.get(memberKey(group.kind, member)) === id) memberIndex.delete(memberKey(group.kind, member));
    emit('disbanded', group, group.leaderId);
    return true;
  }
  // Record a roster. `chooseLeader(members, previousLeaderId)` runs on every call;
  // without it the leader stays until lost, then the first remaining member takes over.
  function sync(id, { kind, members, chooseLeader } = {}) {
    const list = [...new Set(members || [])];
    if (!list.length) { disband(id); return null; }
    const old = groups.get(id);
    const previous = old?.leaderId;
    const leaderId = chooseLeader?.(list, previous) ?? (list.includes(previous) ? previous : list[0]);
    const changed = !old || old.members.length !== list.length || list.some(member => !old.members.includes(member));
    if (!changed && leaderId === previous) return copy(old);
    for (const member of old?.members || []) if (!list.includes(member)) memberIndex.delete(memberKey(old.kind, member));
    const group = { id, kind, members: list, leaderId };
    groups.set(id, group);
    for (const member of list) memberIndex.set(memberKey(kind, member), id);
    if (!old) emit('formed', group);
    else {
      if (changed) emit('members', group, previous);
      if (leaderId !== previous) emit('leader', group, previous);
    }
    return copy(group);
  }
  const get = id => copy(groups.get(id)) || null;
  const of = (kind, member) => get(memberIndex.get(memberKey(kind, member)));
  const list = kind => [...groups.values()].filter(group => !kind || group.kind === kind).map(copy);
  const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
  // Where follower number `index` stands around a leader, in the caller's own units.
  const RING = [[1, 0], [-1, 0], [0, 1], [1, 1], [-1, 1], [0, -1], [1, -1], [-1, -1]];
  function followOffset(index, spacing = 1) {
    const lap = 1 + Math.floor(index / RING.length), [x, y] = RING[index % RING.length];
    return { x: x * spacing * lap, y: y * spacing * lap };
  }

  // Temporary groups formed from whoever in a clique is near. options: kind,
  // walker(id), available(id), leaderOf(ids), gameHour(), hash(text),
  // keepsUp(id, leaderId) — true to stay grouped however far behind.
  function create(options) {
    const kind = options.kind || 'clique';
    let serial = 0;
    const joinTiles = options.joinTiles ?? 5, leaveTiles = options.leaveTiles ?? 8;
    const restHours = options.restHours ?? 0.5, seenMs = options.seenMs ?? 3000;
    const mine = new Map(); // member id → { key, ids:Set, since, until }
    const restUntil = new Map(), seen = new Map();
    const scopeOf = id => options.scope?.(id); // Optional owner boundary for one controller serving multiple cliques.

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
      const leaderId = options.leaderOf(ids);
      sync(group.key, { kind, members: ids, chooseLeader: () => leaderId });
      return { ids, leaderId, since: group.since, until: group.until };
    }
    // Drop members who got busy, grew apart or ran out of time.
    function refresh(group, now) {
      if (now >= group.until || now < group.since) {
        // The rest counts from when the group ran out, not from when someone next
        // looked: a group left over from an earlier outing must not block this one.
        for (const id of group.ids) { mine.delete(id); if (now >= group.since) restUntil.set(id, group.until + restHours); }
        group.ids.clear();
        disband(group.key);
        return null;
      }
      const free = [...group.ids].filter(id => present(id) && scopeOf(id) === group.scope);
      const lead = free.length ? options.leaderOf(free) : null;
      const kept = free.filter(id => id === lead || within(id, lead, leaveTiles) || options.keepsUp?.(id, lead));
      for (const id of group.ids) if (!kept.includes(id)) mine.delete(id);
      group.ids = new Set(kept);
      if (kept.length < 2) { for (const id of kept) mine.delete(id); group.ids.clear(); disband(group.key); return null; }
      return view(group);
    }

    // The id's current group, forming or joining one with a nearby clique mate.
    function groupOf(id, cliqueIds) {
      const now = options.gameHour();
      seen.set(id, Date.now());
      const current = mine.get(id);
      const live = current && refresh(current, now);
      if (live?.ids.includes(id)) return live;
      if (resting(id, now) || options.available?.(id) === false) return null;
      for (const other of cliqueIds) {
        if (other === id || scopeOf(other) !== scopeOf(id) || !present(other) || resting(other, now)) continue;
        const theirs = mine.get(other);
        const found = theirs && refresh(theirs, now);
        if (theirs && !found) continue;
        if (!within(id, found ? found.leaderId : other, joinTiles)) continue;
        // A group lasts one to two game hours.
        const group = found ? theirs : { key: `${kind}:${++serial}`, ids: new Set([other]), scope: scopeOf(id), since: now, until: now + 1 + (options.hash(`${other}:${id}:${now}`) % 100) / 100 };
        group.ids.add(id);
        for (const member of group.ids) mine.set(member, group);
        return refresh(group, now);
      }
      return null;
    }

    function leave(id) {
      seen.delete(id); // Immediately release a member whose higher-priority agenda has started.
      const group = mine.get(id);
      if (group) refresh(group, options.gameHour());
    }
    function prune() {
      const now = options.gameHour();
      for (const group of new Set(mine.values())) refresh(group, now);
    }
    return Object.freeze({
      groupOf, leave, prune,
      snapshot: () => [...new Set(mine.values())].map(group => ({ ids:[...group.ids], leaderId:groups.get(group.key)?.leaderId, since:group.since, until:group.until })), // Read-only diagnostics must not publish/refresh a group.
      clear: () => { for (const group of new Set(mine.values())) disband(group.key); mine.clear(); restUntil.clear(); seen.clear(); },
    });
  }
  window.SocialGroups = Object.freeze({ create, sync, disband, get, of, list, subscribe, followOffset });
})();
