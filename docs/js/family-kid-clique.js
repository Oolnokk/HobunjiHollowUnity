// The family's toddlers and children are a clique (the membership). Temporary
// groups form inside it from whoever is near each other: one leader, one or more
// followers. The clique also tags along with the spouse to village events unless
// a child is with the player. RomanceFamily.init() wires this and owns family state.
(() => {
  'use strict';
  const EVENT_OWNER = 'family-spouse-events';
  const EVENT_PRIORITY = 40; // Above vat work (20); below live guard pursuit (80) and the blossom audience (100).
  const EVENT_OVERRIDES = new Set(['festivals', 'romance-wedding', 'five-blossoms-crowning']);
  const TEMPLE = 'map_i_temple';
  // Stand a step apart around the spouse or leader instead of on top of them.
  const AROUND = [[1, 0], [-1, 0], [0, 1], [1, 1], [-1, 1], [2, 0], [-2, 0], [0, 2], [1, -1], [-1, -1]];
  // Where around the farmhouse door the leader takes the group, one pick per two-hour block.
  const FARM_PLAY = [[0, 0], [4, 1], [-4, 1], [2, 4], [-2, 4], [5, 3], [-5, 3]];
  const JOIN_TILES = 5; // Kids this close can group up.
  const LEAVE_TILES = 8; // A toddler left further behind than this drops out.
  const REST_HOURS = 0.5; // After a group breaks up its kids play on their own for a while.
  const SEEN_MS = 3000; // A kid counts as free only while their routine keeps asking for playtime.
  // Never saved: groups are temporary.
  const groups = new Map(); // child id → { ids:Set, since, until }
  const restUntil = new Map();
  const freeSeen = new Map();
  let deps = null;

  const members = () => deps.family().children.filter(child => deps.phaseOf(child) !== 'basket');

  // One child-stage kid among toddlers leads (they are the oldest). Several
  // children beside toddlers: a random child. All one stage: a random member.
  // The random pick is a daily ranking, so regrouping doesn't reshuffle leaders.
  function leaderOf(kids, rawDay) {
    const older = kids.filter(child => deps.phaseOf(child) === 'child');
    let best = null, score = Infinity;
    for (const child of older.length ? older : kids) {
      const roll = deps.helpers.hashInt(`family-clique:${rawDay}:${child.id}`);
      if (roll < score) { best = child; score = roll; }
    }
    return best;
  }

  const gameHour = () => deps.helpers.rawDay() * 24 + deps.helpers.clockHour();
  const isFree = child => Date.now() - (freeSeen.get(child.id) ?? -Infinity) < SEEN_MS && !withPlayer(child);
  function within(a, b, tiles) {
    const wa = deps.helpers.findWalker(a.id), wb = deps.helpers.findWalker(b.id);
    const pa = wa?.root?.position, pb = wb?.root?.position;
    return !!(pa && pb) && wa.area === wb.area && Math.hypot(pa.x - pb.x, pa.z - pb.z) <= tiles;
  }

  function disband(group, now) {
    for (const id of group.ids) { groups.delete(id); restUntil.set(id, now + REST_HOURS); }
  }
  // Drop members who got busy, grew apart or ran out of time. Children keep up
  // with a child leader through doorways; toddlers have to stay close.
  function refresh(group, now) {
    if (now >= group.until || now < group.since) { disband(group, now); return null; }
    const kids = members().filter(child => group.ids.has(child.id) && isFree(child));
    const lead = leaderOf(kids, deps.helpers.rawDay());
    const kept = lead ? kids.filter(child => child === lead || within(child, lead, LEAVE_TILES)
      || (deps.phaseOf(child) === 'child' && deps.phaseOf(lead) === 'child')) : [];
    for (const id of group.ids) if (!kept.some(child => child.id === id)) groups.delete(id);
    group.ids = new Set(kept.map(child => child.id));
    if (kept.length < 2) { for (const id of group.ids) groups.delete(id); return null; }
    return { group, kids: kept, lead };
  }
  const resting = (id, now) => now < (restUntil.get(id) ?? -Infinity) && (restUntil.get(id) - now) <= REST_HOURS;

  // The child's current group, forming or joining one with whoever is near.
  function groupOf(child) {
    const now = gameHour();
    freeSeen.set(child.id, Date.now());
    const current = groups.get(child.id);
    const live = current && refresh(current, now);
    if (live?.group.ids.has(child.id)) return live;
    if (resting(child.id, now)) return null;
    for (const other of members()) {
      if (other === child || !isFree(other) || resting(other.id, now)) continue;
      const theirs = groups.get(other.id);
      const found = theirs && refresh(theirs, now);
      if (theirs && !found) continue;
      if (!within(child, found ? found.lead : other, JOIN_TILES)) continue;
      // A group lasts one to two game hours.
      const group = found?.group || { ids: new Set([other.id]), since: now, until: now + 1 + (deps.helpers.hashInt(`${other.id}:${child.id}:${now}`) % 100) / 100 };
      group.ids.add(child.id);
      for (const id of group.ids) groups.set(id, group);
      return refresh(group, now);
    }
    return null;
  }

  function near(spot, child) {
    const index = Math.max(0, members().indexOf(child));
    const [dc, dr] = AROUND[index % AROUND.length];
    return deps.helpers.nearestWalkable(spot.area, Math.floor(spot.c) + dc, Math.floor(spot.r) + dr, 3);
  }

  function farmPlaySpot(lead) {
    const H = deps.helpers;
    const door = H.farmhouseDoorAnchor();
    if (!door) return null;
    const block = Math.floor(H.clockHour() / 2);
    const [dc, dr] = FARM_PLAY[H.hashInt(`${lead.id}:${H.rawDay()}:${block}:clique-spot`) % FARM_PLAY.length];
    const spot = H.nearestWalkable('farm', door.c + dc, door.r + dr, 5) || door;
    return { area: 'farm', c: spot.c, r: spot.r, activity: 'playing outside', wanderMode: 'radius', wanderRadiusTiles: 2 };
  }

  // Free playtime target (after vat, meals, sleep and chores). Null leaves the
  // child to their own routine. `townTarget` is RomanceFamily's existing visit
  // rule; toddlers never use it.
  function playTarget(child, townTarget) {
    if (!deps || !members().includes(child)) return null;
    const found = groupOf(child);
    if (!found) return null;
    const { lead } = found;
    if (child === lead) {
      const spot = (deps.phaseOf(lead) === 'child' && townTarget(lead)) || farmPlaySpot(lead);
      return spot ? { ...spot, stationId: `family_group_${child.id}` } : null;
    }
    const walker = deps.helpers.findWalker(lead.id); // Followers follow where the leader is now.
    const spot = near({ area: walker.area, c: walker.root.position.x, r: walker.root.position.z }, child);
    if (!spot) return null;
    return { area: walker.area, c: spot.c, r: spot.r, activity: `following ${lead.name}`,
      stationId: `family_group_${child.id}`, groupLeaderId: lead.id, wanderMode: 'radius', wanderRadiusTiles: 1 };
  }

  function withPlayer(child) {
    return !!(child.followPlayer || child.carryBy || window.FamilyBabyBurdens?.isProxyActive?.(child.id)
      || window.NpcFollowing?.isCompanion?.(child.id));
  }

  // The spouse's live destination when it is a village occasion, else null.
  function spouseEvent() {
    const spouseId = window.RomanceSystem?.getSpouse?.()?.npcId;
    const walker = spouseId ? deps.helpers.findWalker(spouseId) : null;
    const target = walker?.currentScheduleTarget;
    if (!target || window.RomanceSystem?.isOnDateWith?.(spouseId)) return null;
    const attending = target.communityScheduleId // Temple Service and any later community gathering.
      || EVENT_OVERRIDES.has(target.overrideOwner)
      || window.RomanceSystem?.isSpouseOuting?.() // Communion, prayer or festival trip with the player.
      || (target.area === TEMPLE && walker.rec?.scheduleHooks?.workBuildingId !== 'temple'); // A temple worker's ordinary shift is not an occasion.
    return attending ? { target, walker } : null;
  }

  function eventTarget(rec) {
    if (!deps || !rec?.isChild) return null;
    const child = members().find(entry => entry.id === rec.id);
    if (!child || withPlayer(child)) return null;
    const event = spouseEvent();
    if (!event) return null;
    const spot = near(event.target, child);
    if (!spot) return null;
    return { area: event.target.area, c: spot.c, r: spot.r, rotY: event.target.rotY, pose: 'stand',
      activity: `with ${event.walker.rec?.name || 'the family'}`, stationId: `family_event_${child.id}` };
  }

  function init(injected) {
    deps = injected;
    groups.clear(); restUntil.clear(); freeSeen.clear();
    window.NpcScheduling?.registerTargetOverride?.(EVENT_OWNER, eventTarget, EVENT_PRIORITY);
  }

  window.FamilyKidClique = Object.freeze({ init, playTarget, eventTarget,
    snapshot: () => [...new Set(groups.values())].map(group => ({ members: [...group.ids], until: group.until,
      leader: leaderOf(members().filter(child => group.ids.has(child.id)), deps.helpers.rawDay())?.id })) });
})();
