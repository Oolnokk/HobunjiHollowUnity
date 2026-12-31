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

  const byId = id => deps.family().children.find(child => child.id === id);
  // Temporary groups (js/social-groups.js). Children keep up with a child leader
  // through doorways; toddlers have to stay close.
  function createGroups() {
    return window.SocialGroups.create({
      kind: 'family-kids',
      walker: id => deps.helpers.findWalker(id),
      available: id => { const child = byId(id); return !!child && !withPlayer(child); },
      leaderOf: ids => leaderOf(ids.map(byId), deps.helpers.rawDay())?.id,
      gameHour: () => deps.helpers.rawDay() * 24 + deps.helpers.clockHour(),
      hash: text => deps.helpers.hashInt(text),
      keepsUp: (id, leadId) => deps.phaseOf(byId(id)) === 'child' && deps.phaseOf(byId(leadId)) === 'child',
    });
  }
  function groupOf(child) {
    const found = social.groupOf(child.id, members().map(kid => kid.id));
    return found && { lead: byId(found.leaderId) };
  }

  function near(spot, child, kids = members()) {
    const index = Math.max(0, kids.findIndex(entry => entry.id === child.id));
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
      || target.familyEvent // Spirit Communion (js/family-agenda.js).
      || EVENT_OVERRIDES.has(target.overrideOwner)
      || window.RomanceSystem?.isSpouseOuting?.() // Communion, prayer or festival trip with the player.
      || (target.area === TEMPLE && walker.rec?.scheduleHooks?.workBuildingId !== 'temple'); // A temple worker's ordinary shift is not an occasion.
    return attending ? { target, walker } : null;
  }

  function offlineEventTarget(child, household) {
    if (!deps || !child || !household || deps.phaseOf(child) === 'basket' || withPlayer(child)
      || window.FamilyMeals?.inactiveTargetFor?.({ id: child.id }, household)) return null;
    const spouseId = household.romance?.spouse?.npcId;
    if (!spouseId) return null;
    const H = deps.helpers, spouse = H.npcRecord?.(spouseId) || { id: spouseId };
    const event = window.FamilyAgenda?.weeklyEvent?.(spouse, household);
    // A real festival schedule can already have placed the spouse; when unobserved,
    // use the existing festival destination, not the visiting player's location.
    const live = H.findWalker?.(spouseId)?.currentScheduleTarget;
    const target = event?.festival ? (live?.overrideOwner === 'festivals' ? live : window.SpouseSocialLife?.destinationFor?.('festival')) : event;
    if (!target || !Number.isFinite(target.c) || !Number.isFinite(target.r)) return null;
    const kids = (household.romance.family?.children || []).filter(entry => entry?.id && deps.phaseOf(entry) !== 'basket');
    const spot = near(target, child, kids);
    return spot ? { area: target.area, c: spot.c, r: spot.r, rotY: target.rotY, pose: 'stand',
      activity: 'with the family', stationId: 'family_event_' + child.id } : null;
  }
  function eventTarget(rec) {
    if (!deps || !rec?.isChild) return null;
    const resident = window.FarmAccess?.otherHouseholdNpc?.(rec.id);
    if (resident?.child) return offlineEventTarget(resident.child, resident.household);
    const child = members().find(entry => entry.id === rec.id);
    if (!child || withPlayer(child) || window.FamilyMeals?.targetFor?.({ id: child.id })) return null; // Meals come before events.
    const event = spouseEvent();
    if (!event) return null;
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

  window.FamilyKidClique = Object.freeze({ init, playTarget, eventTarget, offlineEventTarget,
    snapshot: () => (social?.snapshot() || []).map(group => ({ members: group.ids, until: group.until, leader: group.leaderId })) });
})();
