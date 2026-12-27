// Den predators hunt as a pack behind one leader (roster kept in js/social-groups.js).
// game.js asks during a predator's ordinary active hours only, so combat, fleeing,
// foraging, sleep and den rest all still come first.
(() => {
  'use strict';
  const KIND = 'den-pack', REFRESH_MS = 500;
  const SOLITARY = /^grehlr/; // Grehlr keep separate home points and go their own ways.
  const RANK = /alpha|den-mother/;
  let lastRefresh = -Infinity, lastRoster = null;
  const members = new Map(); // creature id → live creature
  const eligible = c => !!c?.denKey && !c.herdKey && !c.isCompanion && !c.banditCompanion && c.health > 0 && !c._downed && !c._denHidden
    && c.def?.diet !== 'herbivore' && !SOLITARY.test(String(c.creatureKey || ''));

  // An alpha leads; otherwise the sturdiest. Only a newly lost leader is replaced.
  function chooseLeader(ids, previous) {
    if (ids.includes(previous)) return previous;
    const score = id => { const c = members.get(id); return (RANK.test(c.creatureKey) ? 1e9 : 0) + (c.maxHealth || 0); };
    return ids.reduce((best, id) => score(id) > score(best) ? id : best);
  }
  function refresh(creatures) {
    members.clear();
    const packs = new Map();
    for (const c of creatures) {
      if (!eligible(c)) continue;
      const key = `${KIND}:${c.areaId}:${c.denKey}`;
      members.set(c.id, c);
      if (!packs.has(key)) packs.set(key, []);
      packs.get(key).push(c.id);
    }
    for (const group of window.SocialGroups.list(KIND)) if (!packs.has(group.id)) window.SocialGroups.disband(group.id);
    for (const [key, ids] of packs) window.SocialGroups.sync(key, { kind: KIND, members: ids, chooseLeader });
  }
  // Where a follower should be heading, or null for leaders and lone animals.
  function followPoint(c, creatures, tile) {
    if (!window.SocialGroups || !eligible(c)) return null;
    const now = performance.now();
    if (creatures !== lastRoster || now - lastRefresh >= REFRESH_MS) { lastRoster = creatures; lastRefresh = now; refresh(creatures); }
    const group = window.SocialGroups.of(KIND, c.id);
    if (!group || group.leaderId === c.id) return null;
    const leader = members.get(group.leaderId);
    if (!leader || !eligible(leader) || leader.areaId !== c.areaId) return null;
    const index = group.members.filter(id => id !== group.leaderId).indexOf(c.id);
    const offset = window.SocialGroups.followOffset(index, tile * 1.2);
    return { x: leader.x + offset.x, y: leader.y + offset.y, leaderId: group.leaderId };
  }
  window.DenPackGroups = Object.freeze({ followPoint });
})();
