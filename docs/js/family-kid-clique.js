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
  let deps = null, social = null;

  function members(household) {
    const children = household ? household.romance?.family?.children : deps.family().children;
    return (Array.isArray(children) ? children : []).filter(child => child?.id && deps.phaseOf(child) !== 'basket');
  }
  const residentFor = id => window.FarmAccess?.otherHouseholdNpc?.(id);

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

  const activeChild = id => deps.family().children.find(child => child.id === id);
  const byId = id => activeChild(id) || residentFor(id)?.child;
  const scopeOf = id => {
    if (activeChild(id)) return 'active';
    const owner = residentFor(id)?.household?.characterId;
    return owner ? 'resident:' + owner : undefined;
  };
  const observedWalker = id => {
    const walker = deps.helpers.findWalker(id);
    return walker && walker.area === deps.observedArea?.() && walker.root?.position && walker.root.visible !== false ? walker : null;
  };
  // Temporary groups (js/social-groups.js). Children keep up with a child leader
  // through doorways; toddlers have to stay close.
  function createGroups() {
    return window.SocialGroups.create({
      kind: 'family-kids',
      walker: id => deps.helpers.findWalker(id),
      available: id => {
        const child = byId(id);
        return !!child && deps.phaseOf(child) !== 'basket' && !withPlayer(child)
          && (!!activeChild(id) || !!observedWalker(id));
      },
      scope: scopeOf,
      leaderOf: ids => leaderOf(ids.map(byId).filter(Boolean), deps.helpers.rawDay())?.id,
      gameHour: () => deps.helpers.rawDay() * 24 + deps.helpers.clockHour(),
      hash: text => deps.helpers.hashInt(text),
      keepsUp: (id, leadId) => !!activeChild(id) && !!activeChild(leadId) && deps.phaseOf(byId(id)) === 'child' && deps.phaseOf(byId(leadId)) === 'child',
    });
  }
  function groupOf(child, kids = members()) {
    const found = social.groupOf(child.id, kids.map(kid => kid.id));
    return found && { lead: byId(found.leaderId) };
  }

  function near(spot, child, kids = members()) {
    const index = Math.max(0, kids.findIndex(entry => entry.id === child.id));
    const [dc, dr] = AROUND[index % AROUND.length];
    return deps.helpers.nearestWalkable(spot.area, Math.floor(spot.c) + dc, Math.floor(spot.r) + dr, 3);
  }

  function farmPlaySpot(lead, homeId) {
    const H = deps.helpers;
    const door = H.farmhouseDoorAnchor(homeId);
    if (!door) return null;
    const block = Math.floor(H.clockHour() / 2);
    const [dc, dr] = FARM_PLAY[H.hashInt(`${lead.id}:${H.rawDay()}:${block}:clique-spot`) % FARM_PLAY.length];
    const spot = H.nearestWalkable('farm', door.c + dc, door.r + dr, 5) || door;
    return { area: 'farm', c: spot.c, r: spot.r, activity: 'playing outside', wanderMode: 'radius', wanderRadiusTiles: 2 };
  }

  // Free playtime target (after vat, meals, sleep and chores). Null leaves the
  // child to their own routine. `townTarget` is RomanceFamily's existing visit
  // rule; toddlers never use it.
  function groupPlayTarget(child, kids, leaderTarget) {
    const found = groupOf(child, kids);
    if (!found?.lead) return null;
    const { lead } = found;
    if (child.id === lead.id) {
      const spot = leaderTarget(lead);
      return spot ? { ...spot, stationId: `family_group_${child.id}` } : null;
    }
    const walker = deps.helpers.findWalker(lead.id); // Followers follow where the leader is now.
    if (!walker?.root?.position) return null;
    const spot = near({ area: walker.area, c: walker.root.position.x, r: walker.root.position.z }, child, kids);
    if (!spot) return null;
    return { area: walker.area, c: spot.c, r: spot.r, activity: `following ${lead.name}`,
      stationId: `family_group_${child.id}`, groupLeaderId: lead.id, wanderMode: 'radius', wanderRadiusTiles: 1 };
  }
  function playTarget(child, townTarget) {
    if (!deps || !members().includes(child)) return null;
    return groupPlayTarget(child, members(), lead => (deps.phaseOf(lead) === 'child' && townTarget(lead)) || farmPlaySpot(lead));
  }
  // Logical destinations remain deterministic without walkers. Only siblings
  // physically on the observed free-play map may form a temporary live clique.
  function offlinePlayTarget(child, household, planned) {
    if (!deps || !planned || withPlayer(child) || deps.phaseOf(child) === 'basket'
      || planned.area !== observedWalker(child.id)?.area || (planned.area === 'town' && deps.phaseOf(child) !== 'child')) {
      social?.leave?.(child.id);
      return null;
    }
    const kids = members(household).filter(kid => planned.area !== 'town' || deps.phaseOf(kid) === 'child');
    const target = groupPlayTarget(child, kids, lead => planned.area === 'farm' ? farmPlaySpot(lead, household.homeId) : planned);
    // The shared town activity planner can convert this free-play target into
    // its reciprocal child play session; it still owns the actual play motion.
    return target?.groupLeaderId && planned.area === 'town'
      ? { ...target, activity: 'playing with ' + (byId(target.groupLeaderId)?.name || 'a sibling') } : target;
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
      || target.familyEvent // Spirit Communion (js/family-agenda.js).
      || EVENT_OVERRIDES.has(target.overrideOwner)
      || window.RomanceSystem?.isSpouseOuting?.() // Communion, prayer or festival trip with the player.
      || (target.area === TEMPLE && walker.rec?.scheduleHooks?.workBuildingId !== 'temple'); // A temple worker's ordinary shift is not an occasion.
    return attending ? { target, walker } : null;
  }

  function offlineEventTarget(child, household) {
    if (!deps || !child || !household || deps.phaseOf(child) === 'basket' || withPlayer(child)
      || (household.homeId && window.HousePieces?.cabinForHome?.(household.homeId)?.stage !== 'built')
      || window.FamilyMeals?.inactiveTargetFor?.({ id: child.id }, household)) return null;
    const spouseId = household.romance?.spouse?.npcId;
    if (!spouseId) return null;
    const H = deps.helpers, spouse = H.npcRecord?.(spouseId) || { id: spouseId };
    const event = window.FamilyAgenda?.weeklyEvent?.(spouse, household);
    // A real festival schedule can already have placed the spouse; when unobserved,
    // use the existing festival destination, not the visiting player's location.
    const live = H.findWalker?.(spouseId)?.currentScheduleTarget;
    const target = event?.festival ? (live?.overrideOwner === 'festivals' ? live : window.SpouseSocialLife?.destinationFor?.('festival', household)) : event;
    if (!target || !Number.isFinite(target.c) || !Number.isFinite(target.r)) return null;
    return residentFamilyStop(child, household, target, 'family_event_');
  }
  function residentFamilyStop(child, household, target, prefix) {
    if (!target || !Number.isFinite(target.c) || !Number.isFinite(target.r)) return null;
    const spot = near(target, child, members(household));
    return spot ? { area: target.area, c: spot.c, r: spot.r, rotY: target.rotY, pose: 'stand',
      activity: 'with the family', stationId: prefix + child.id } : null;
  }
  // Optional outings are queried only after the child's actual paid work and
  // vat schedule, never through the high-priority weekly-event override.
  function offlineOutingTarget(child, household) {
    if (!deps || !child || !household || deps.phaseOf(child) === 'basket' || withPlayer(child) || child.vatId) return null;
    const outing = window.FamilyAgenda?.residentOuting?.(household);
    return residentFamilyStop(child, household, outing, 'family_outing_');
  }
  function eventTarget(rec) {
    if (!deps || !rec?.isChild) return null;
    const resident = window.FarmAccess?.otherHouseholdNpc?.(rec.id);
    if (resident?.child) {
      const target = offlineEventTarget(resident.child, resident.household);
      if (target) social?.leave?.(rec.id);
      return target;
    }
    const child = members().find(entry => entry.id === rec.id);
    if (!child || withPlayer(child) || window.FamilyMeals?.targetFor?.({ id: child.id })) return null; // Meals come before events.
    const event = spouseEvent();
    if (!event) return null;
    social?.leave?.(rec.id);
    const spot = near(event.target, child);
    if (!spot) return null;
    return { area: event.target.area, c: spot.c, r: spot.r, rotY: event.target.rotY, pose: 'stand',
      activity: `with ${event.walker.rec?.name || 'the family'}`, stationId: `family_event_${child.id}` };
  }

  function init(injected) {
    deps = injected;
    social?.clear();
    social = createGroups();
    window.NpcScheduling?.registerTargetOverride?.(EVENT_OWNER, eventTarget, EVENT_PRIORITY);
  }

  window.FamilyKidClique = Object.freeze({ init, playTarget, offlinePlayTarget, eventTarget, offlineEventTarget, offlineOutingTarget,
    leave: id => social?.leave?.(id), prune: () => social?.prune?.(), clear: () => social?.clear?.(),
    snapshot: () => (social?.snapshot() || []).map(group => ({ household: scopeOf(group.leaderId), members: group.ids, until: group.until, leader: group.leaderId })) });
})();
